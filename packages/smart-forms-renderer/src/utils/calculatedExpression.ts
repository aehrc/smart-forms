/*
 * Copyright 2025 Commonwealth Scientific and Industrial Research
 * Organisation (CSIRO) ABN 41 687 119 230.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import type { CalculatedExpression } from '../interfaces/calculatedExpression.interface';
import fhirpath from 'fhirpath';
import fhirpath_r4_model from 'fhirpath/fhir-context/r4';
import type {
  Coding,
  Quantity,
  Questionnaire,
  QuestionnaireItem,
  QuestionnaireItemAnswerOption,
  QuestionnaireResponse,
  QuestionnaireResponseItem,
  QuestionnaireResponseItemAnswer
} from 'fhir/r4';
import { emptyResponse } from './emptyResource';
import {
  cacheTerminologyResult,
  createFhirPathContext,
  handleFhirPathResult,
  isExpressionCached
} from './fhirpath';
import { getQrItemsIndex, mapQItemsIndex } from './mapItem';
import { createEmptyQrGroup, createEmptyQrItem, updateQrItemsInGroup } from './qrItem';
import { qrItemHasItemsOrAnswer } from './manageForm';
import dayjs from 'dayjs';
import { updateQuestionnaireResponse } from './genericRecursive';
import { deepEqual } from 'fast-equals';
import type { Variables } from '../interfaces';
import type { ItemScopes } from './itemScopes';
import { getItemContext, getRepetitionScope } from './itemScopes';
import type { ComputedNewAnswers } from '../interfaces/computedUpdates.interface';
import { nanoid } from 'nanoid';
import { getDecimalPrecision, getQuantityUnit } from './extensions';
import { convertCodingsToAnswerOptions, getRelevantCodingProperties } from './choice';
import { getCodingsForAnswerValueSet } from './valueSet';
import { questionnaireStore } from '../stores';
import { parseAndConvertUcumQuantities } from './ucumQuantityConversion';

interface EvaluateInitialCalculatedExpressionsParams {
  initialResponse: QuestionnaireResponse;
  questionnaire: Questionnaire;
  calculatedExpressions: Record<string, CalculatedExpression[]>;
  variables: Variables;
  existingFhirPathContext: Record<string, any>;
  fhirPathTerminologyCache: Record<string, any>;
  terminologyServerUrl: string;
}

function getCalculatedExpressionResult(
  from: CalculatedExpression['from'],
  result: CalculatedExpression['value'][]
): CalculatedExpression['value'] {
  // Answer expressions may return a collection; presentation expressions stay scalar.
  return from === 'item' && result.length > 1 ? result : result[0];
}

function getCalculatedAnswerValue(
  value: CalculatedExpression['value'],
  repeats: boolean | undefined
): CalculatedExpression['value'] {
  return Array.isArray(value) && !repeats ? (value[0] ?? null) : value;
}

/**
 * Whether an item's calculated value (its `from: 'item'` expression) changed between the previous
 * and the current calculated expressions - the rule for when a calculated value is written.
 *
 * - A value that has not been evaluated yet (undefined) has not changed.
 * - A value with no previous expression has changed.
 * - For a non-repeating item only the first value of a collection counts, so discarded members
 *   don't overwrite an edited answer when the value it shows has not changed.
 */
function hasCalculatedValueChanged(
  previousCalcExpressions: CalculatedExpression[] | undefined,
  currentCalcExpressions: CalculatedExpression[] | undefined,
  repeats: boolean | undefined
): boolean {
  const current = currentCalcExpressions?.find((calcExpression) => calcExpression.from === 'item');
  if (!current || current.value === undefined) {
    return false;
  }

  const previous = previousCalcExpressions?.find(
    (calcExpression) => calcExpression.from === 'item'
  );
  if (!previous) {
    return true;
  }

  return !deepEqual(
    getCalculatedAnswerValue(current.value, repeats),
    getCalculatedAnswerValue(previous.value, repeats)
  );
}

/**
 * The values of an expression that has a value per repeat group instance, for the instances whose value changed, by the
 * same rule as `hasCalculatedValueChanged()`. An instance without a previous value is new, so it is left to
 * `applyCalculatedExpressionValuesToNewInstances()`, unless the expression has not been evaluated before at all.
 */
function getChangedInstanceValues(
  previous: CalculatedExpression | undefined,
  current: CalculatedExpression,
  repeats: boolean | undefined
): Record<string, CalculatedExpression['value']> {
  return Object.fromEntries(
    Object.entries(current.instanceValues ?? {}).filter(([instanceId, value]) => {
      const previousValue = previous?.instanceValues ? previous.instanceValues[instanceId] : null;
      return (
        previousValue !== undefined &&
        !deepEqual(
          getCalculatedAnswerValue(value, repeats),
          getCalculatedAnswerValue(previousValue, repeats)
        )
      );
    })
  );
}

/**
 * The value an expression has in a repeat group instance. Returns undefined if it has not been evaluated.
 */
export function getValueInInstance(
  calcExpression: CalculatedExpression,
  instanceId: string | null | undefined
): CalculatedExpression['value'] {
  if (!calcExpression.instanceValues) {
    return calcExpression.value;
  }
  return instanceId ? calcExpression.instanceValues[instanceId] : undefined;
}

/**
 * The value to show for an expression in a repeat group instance. An instance that is not in the response yet (e.g. one
 * the user just added) shows the value for an instance without any answers.
 */
export function getDisplayValueInInstance(
  calcExpression: CalculatedExpression,
  instanceId: string | null
): CalculatedExpression['value'] {
  const instanceValue = getValueInInstance(calcExpression, instanceId);
  return instanceValue === undefined ? calcExpression.value : instanceValue;
}

/**
 * Evaluates an expression that can have a different value in each repetition of a repeating group, and saves the values
 * into `instanceValues`. An expression whose value is the same in every repetition is left alone.
 *
 * @returns Whether any value changed
 */
async function evaluateInstanceValues(
  linkId: string,
  calcExpression: CalculatedExpression,
  itemScopes: ItemScopes | undefined,
  terminologyServerUrl: string
): Promise<boolean> {
  const scope = getRepetitionScope(itemScopes, linkId, calcExpression.expression);
  if (!scope) {
    return false;
  }

  const instanceValues: Record<string, CalculatedExpression['value']> = {};
  for (const { id, context } of scope.repetitions) {
    if (!id) {
      continue;
    }

    try {
      const result = await handleFhirPathResult(
        fhirpath.evaluate({}, calcExpression.expression, context, fhirpath_r4_model, {
          async: true,
          terminologyUrl: terminologyServerUrl
        })
      );
      instanceValues[id] = getCalculatedExpressionResult(calcExpression.from, result) ?? null;
    } catch (e) {
      console.warn(e.message, `LinkId: ${linkId}\nExpression: ${calcExpression.expression}`);
      instanceValues[id] = calcExpression.instanceValues?.[id] ?? null;
    }
  }

  if (deepEqual(calcExpression.instanceValues, instanceValues)) {
    return false;
  }
  calcExpression.instanceValues = instanceValues;
  return true;
}

/**
 * The context to evaluate the single `value` of an expression with. If the expression also has a value per repetition,
 * `value` is for a repetition that is not in the response yet, i.e. one without any answers.
 */
function getSingleValueContext(
  linkId: string,
  calcExpression: CalculatedExpression,
  itemScopes: ItemScopes | undefined,
  rootContext: Record<string, any>
): Record<string, any> {
  return (
    getRepetitionScope(itemScopes, linkId, calcExpression.expression)?.blankContext ??
    getItemContext(itemScopes, linkId, rootContext)
  );
}

export async function evaluateInitialCalculatedExpressions(
  params: EvaluateInitialCalculatedExpressionsParams
): Promise<{
  initialCalculatedExpressions: Record<string, CalculatedExpression[]>;
  updatedFhirPathContext: Record<string, any>;
  fhirPathTerminologyCache: Record<string, any>;
}> {
  const {
    initialResponse,
    questionnaire,
    calculatedExpressions,
    variables,
    existingFhirPathContext,
    terminologyServerUrl
  } = params;
  let { fhirPathTerminologyCache } = params;

  // Return early if initialResponse is empty or there are no calculated expressions to evaluate
  if (
    deepEqual(initialResponse, structuredClone(emptyResponse)) ||
    Object.keys(calculatedExpressions).length === 0
  ) {
    return {
      initialCalculatedExpressions: calculatedExpressions,
      updatedFhirPathContext: existingFhirPathContext,
      fhirPathTerminologyCache
    };
  }

  let initialCalculatedExpressions: Record<string, CalculatedExpression[]> = {
    ...calculatedExpressions
  };

  // If 'value' key does not exist in calculated expressions, initialise it to null
  initialCalculatedExpressions = initialiseCalculatedExpressionValuesToNull(
    initialCalculatedExpressions
  );

  const fhirPathEvalResult = await createFhirPathContext(
    initialResponse,
    questionnaire,
    variables,
    existingFhirPathContext,
    fhirPathTerminologyCache,
    terminologyServerUrl
  );
  const { fhirPathContext: updatedFhirPathContext, itemScopes } = fhirPathEvalResult;
  fhirPathTerminologyCache = fhirPathEvalResult.fhirPathTerminologyCache;

  for (const linkId in initialCalculatedExpressions) {
    const itemCalcExpressions = calculatedExpressions[linkId];

    for (const calcExpression of itemCalcExpressions) {
      if (isExpressionCached(calcExpression.expression, fhirPathTerminologyCache)) {
        continue;
      }

      await evaluateInstanceValues(linkId, calcExpression, itemScopes, terminologyServerUrl);

      try {
        const fhirPathResult = fhirpath.evaluate(
          {},
          calcExpression.expression,
          getSingleValueContext(linkId, calcExpression, itemScopes, updatedFhirPathContext),
          fhirpath_r4_model,
          {
            async: true,
            terminologyUrl: terminologyServerUrl
          }
        );
        const result = await handleFhirPathResult(fhirPathResult);

        // If fhirPathResult is an async terminology call, cache the result
        if (fhirPathResult instanceof Promise) {
          cacheTerminologyResult(calcExpression.expression, result, fhirPathTerminologyCache);
        }

        const value = getCalculatedExpressionResult(calcExpression.from, result);
        if (result.length > 0 && !deepEqual(calcExpression.value, value)) {
          calcExpression.value = value;
        }
      } catch (e) {
        console.warn(e.message, `LinkId: ${linkId}\nExpression: ${calcExpression.expression}`);
      }
    }

    initialCalculatedExpressions[linkId] = itemCalcExpressions;
  }

  return {
    initialCalculatedExpressions,
    updatedFhirPathContext,
    fhirPathTerminologyCache
  };
}

// If 'value' key does not exist in calculated expressions, initialise it to null
// This is so it doesn't trigger a UI change when calcExpression.value goes from "undefined" to "null"
// This might potentially introduce unintended issues? - need to keep an eye on this function
function initialiseCalculatedExpressionValuesToNull(
  calculatedExpressions: Record<string, CalculatedExpression[]>
) {
  for (const linkId in calculatedExpressions) {
    const itemCalcExpressions = calculatedExpressions[linkId];

    for (const calcExpression of itemCalcExpressions) {
      if (!('value' in calcExpression)) {
        calcExpression.value = null;
      }
    }
  }

  return calculatedExpressions;
}

export async function evaluateCalculatedExpressionsFhirPath(
  fhirPathContext: Record<string, any>,
  fhirPathTerminologyCache: Record<string, any>,
  calculatedExpressions: Record<string, CalculatedExpression[]>,
  terminologyServerUrl: string,
  itemScopes?: ItemScopes
): Promise<{
  calculatedExpsIsUpdated: boolean;
  updatedCalculatedExpressions: Record<string, CalculatedExpression[]>;
  computedNewAnswers: ComputedNewAnswers;
}> {
  const updatedCalculatedExpressions: Record<string, CalculatedExpression[]> = {
    ...calculatedExpressions
  };

  let isUpdated = false;
  const computedNewAnswers: ComputedNewAnswers = {};
  for (const linkId in calculatedExpressions) {
    const itemCalcExpressions = calculatedExpressions[linkId];

    for (const calcExpression of itemCalcExpressions) {
      if (isExpressionCached(calcExpression.expression, fhirPathTerminologyCache)) {
        continue;
      }

      if (await evaluateInstanceValues(linkId, calcExpression, itemScopes, terminologyServerUrl)) {
        isUpdated = true;
      }

      try {
        const fhirPathResult = fhirpath.evaluate(
          {},
          calcExpression.expression,
          getSingleValueContext(linkId, calcExpression, itemScopes, fhirPathContext),
          fhirpath_r4_model,
          {
            async: true,
            terminologyUrl: terminologyServerUrl
          }
        );
        const result = await handleFhirPathResult(fhirPathResult);

        // If fhirPathResult is an async terminology call, cache the result
        if (fhirPathResult instanceof Promise) {
          cacheTerminologyResult(calcExpression.expression, result, fhirPathTerminologyCache);
        }

        // Update calculatedExpressions if length of result array > 0
        // Only update when current calcExpression value is different from the result, otherwise it will result in an infinite loop as per issue #733
        const value = getCalculatedExpressionResult(calcExpression.from, result);
        if (result.length > 0 && !deepEqual(calcExpression.value, value)) {
          // console.log(calcExpression.value, structuredClone(result));
          isUpdated = true;
          calcExpression.value = value;

          // Update computedNewAnswers if the expression is a cqf-expression for _answerValueSet - clear answers (similar to dynamic value sets)
          if (calcExpression.from === 'item._answerValueSet') {
            computedNewAnswers[linkId] = null;
          }
        }

        // Update calculatedExpression value to null if no result is returned
        if (result.length === 0 && calcExpression.value !== null) {
          isUpdated = true;
          calcExpression.value = null;

          // Update computedNewAnswers if the expression is a cqf-expression for _answerValueSet - clear answers (similar to dynamic value sets)
          if (calcExpression.from === 'item._answerValueSet') {
            computedNewAnswers[linkId] = null;
          }
        }
      } catch (e) {
        console.warn(e.message, `LinkId: ${linkId}\nExpression: ${calcExpression.expression}`);
      }
    }

    updatedCalculatedExpressions[linkId] = itemCalcExpressions;
  }

  return {
    calculatedExpsIsUpdated: isUpdated,
    updatedCalculatedExpressions: updatedCalculatedExpressions,
    computedNewAnswers: computedNewAnswers
  };
}

/**
 * Applies evaluated calculated expression values into a QuestionnaireResponse.
 * Filters out calculated expressions that has value=undefined because in our prior processing step, items without values are set to null.
 * Uses the generic updateQuestionnaireResponse function to recursively apply the values.
 *
 * @param questionnaire - The Questionnaire definition object.
 * @param initialResponse - The target QuestionnaireResponse to be updated.
 * @param questionnaireItemMap - A mapping from linkId to QuestionnaireItem (without 'item' children) for easy lookup.
 * @param previousCalculatedExpressions - A mapping from linkId to array of CalculatedExpression objects that were previously applied.
 * @param updatedCalculatedExpressions - A mapping from linkId to array of CalculatedExpression objects to be applied.
 * @param itemPreferredTerminologyServers - A mapping of `linkId` to preferred terminology server URLs for that item.
 * @param defaultTerminologyServerUrl - The fallback terminology server URL to use if none is specified for an item.
 * @returns The updated QuestionnaireResponse with calculated expression values applied.
 */
export async function applyCalculatedExpressionValuesToResponse(
  questionnaire: Questionnaire,
  initialResponse: QuestionnaireResponse,
  questionnaireItemMap: Record<string, Omit<QuestionnaireItem, 'item'>>,
  previousCalculatedExpressions: Record<string, CalculatedExpression[]>,
  updatedCalculatedExpressions: Record<string, CalculatedExpression[]>,
  itemPreferredTerminologyServers: Record<string, string>,
  defaultTerminologyServerUrl: string
): Promise<QuestionnaireResponse> {
  // Filter calculated expressions, only preserve key-value pairs with values
  const calculatedExpressionsWithValues: Record<string, CalculatedExpression[]> = {};
  for (const linkId in updatedCalculatedExpressions) {
    const itemCalcExpressionsWithValues = updatedCalculatedExpressions[linkId].filter(
      (calcExpression) => calcExpression.value !== undefined
    );

    if (itemCalcExpressionsWithValues.length > 0) {
      calculatedExpressionsWithValues[linkId] = itemCalcExpressionsWithValues;
    }
  }

  // Get the difference between previous and updated calculated expressions
  let diffCalculatedExpressions: Record<string, CalculatedExpression[]> = {};
  for (const [linkId, calculatedExpressionWithValue] of Object.entries(
    calculatedExpressionsWithValues
  )) {
    const repeats = questionnaireItemMap[linkId]?.repeats;
    const calcExpressionFromItem = calculatedExpressionWithValue.find(
      (calcExpression) => calcExpression.from === 'item'
    );
    if (calcExpressionFromItem?.instanceValues) {
      const changedInstanceValues = getChangedInstanceValues(
        previousCalculatedExpressions[linkId]?.find(
          (calcExpression) => calcExpression.from === 'item'
        ),
        calcExpressionFromItem,
        repeats
      );
      if (Object.keys(changedInstanceValues).length > 0) {
        diffCalculatedExpressions[linkId] = [
          { ...calcExpressionFromItem, instanceValues: changedInstanceValues }
        ];
      }
      continue;
    }

    if (
      hasCalculatedValueChanged(
        previousCalculatedExpressions[linkId],
        calculatedExpressionWithValue,
        repeats
      )
    ) {
      diffCalculatedExpressions[linkId] = calculatedExpressionWithValue;
    }
  }

  // Convert UCUM quantity strings in diffCalculatedExpressions to Quantity objects
  diffCalculatedExpressions = await parseAndConvertUcumQuantities(
    diffCalculatedExpressions,
    questionnaireItemMap,
    itemPreferredTerminologyServers,
    defaultTerminologyServerUrl
  );

  return updateQuestionnaireResponse(
    questionnaire,
    initialResponse,
    applyCalculatedExpressionValuesRecursive,
    diffCalculatedExpressions
  );
}

/**
 * Recursively applies calculated expression values to items within a QuestionnaireResponse structure.
 *
 * This function navigates both group and leaf nodes of Questionnaire/QuestionnaireResponse pairs,
 * and integrates evaluated calculated expression values (from calculatedExpressions) into the appropriate QuestionnaireResponseItem(s).
 *
 * @param qItem - The current QuestionnaireItem being processed.
 * @param qrItemOrItems - The corresponding QuestionnaireResponseItem, or array for repeating groups, or null if not present.
 * @param calculatedExpressions - A mapping from linkId to array of CalculatedExpression objects to be applied.
 * @param parentInstanceId - The id of the innermost repeat group instance that qItem is in, if any.
 * @returns The updated QuestionnaireResponseItem, array (for repeating groups), or null if none were updated.
 */
function applyCalculatedExpressionValuesRecursive(
  qItem: QuestionnaireItem,
  qrItemOrItems: QuestionnaireResponseItem | QuestionnaireResponseItem[] | null,
  calculatedExpressions: Record<string, CalculatedExpression[]>,
  parentInstanceId?: string
): QuestionnaireResponseItem | QuestionnaireResponseItem[] | null {
  // For repeat groups, apply to each instance separately so every instance keeps its own child items.
  // Calculations never create instances - an instance is only in the response once the user has
  // filled something in, and then it gets the current values (see
  // applyCalculatedExpressionValuesToNewInstances). Creating one here would bring back gtable rows
  // the user unselected, which are left out of the response.
  // Instances left without items or answers are dropped, same as the renderer does on user edits.
  if (Array.isArray(qrItemOrItems)) {
    return qrItemOrItems.flatMap((qrItemInstance) => {
      const updatedQrItemInstance = applyCalculatedExpressionValuesRecursive(
        qItem,
        qrItemInstance,
        calculatedExpressions
      );
      return updatedQrItemInstance &&
        !Array.isArray(updatedQrItemInstance) &&
        qrItemHasItemsOrAnswer(updatedQrItemInstance)
        ? [updatedQrItemInstance]
        : [];
    });
  }

  let qrItem = qrItemOrItems;
  const instanceId =
    qItem.type === 'group' && qItem.repeats ? (qrItem?.id ?? undefined) : parentInstanceId;
  const childQItems = qItem.item;
  if (childQItems && childQItems.length > 0) {
    const childQrItems = qrItem?.item ?? [];

    const indexMap = mapQItemsIndex(qItem);
    const qrItemsByIndex = getQrItemsIndex(childQItems, childQrItems, indexMap);

    // Otherwise loop through qItem as usual
    for (const [index, childQItem] of childQItems.entries()) {
      const childQRItemOrItems = qrItemsByIndex[index];

      const updatedChildQRItemOrItems = applyCalculatedExpressionValuesRecursive(
        childQItem,
        childQRItemOrItems ?? null,
        calculatedExpressions,
        instanceId
      );

      // Update QR items in repeating group
      if (Array.isArray(updatedChildQRItemOrItems)) {
        // Also update when no instances are left, so instances emptied by a calculation are removed
        if (updatedChildQRItemOrItems.length > 0 || qrItem) {
          // Lazily initialise qrItem so all children are added to the same group object
          if (!qrItem) {
            qrItem = structuredClone(createEmptyQrGroup(qItem));
          }
          updateQrItemsInGroup(
            null,
            {
              linkId: childQItem.linkId,
              qrItems: updatedChildQRItemOrItems
            },
            qrItem,
            indexMap
          );
        }
        continue;
      }

      // Update QR items in non-repeating group
      const updatedChildQRItem = updatedChildQRItemOrItems;
      if (updatedChildQRItem) {
        // Lazily initialise qrItem so all children are added to the same group object
        if (!qrItem) {
          qrItem = structuredClone(createEmptyQrGroup(qItem));
        }
        updateQrItemsInGroup(updatedChildQRItem, null, qrItem, indexMap);
      }
    }

    return applyCalculatedExpressionValuesInNonLeafItem(
      qItem,
      qrItem,
      calculatedExpressions,
      instanceId
    );
  }

  return applyCalculatedExpressionValuesInLeafItem(
    qItem,
    qrItem,
    calculatedExpressions,
    instanceId
  );
}

/**
 * Constructs a `QuestionnaireResponseItem` for a given `QuestionnaireItem` based on a calculated expression.
 *
 * If a calculated expression (with `from: 'item'`) exists for the given item and has a defined value, it is parsed
 * into a `QuestionnaireResponseItemAnswer` and returned within a `QuestionnaireResponseItem`.
 *
 * - If no relevant expression exists or the value is `undefined`, the function returns `undefined` (leaves existing response unchanged).
 * - If the value is `null`, an empty `QuestionnaireResponseItem` is returned.
 * - If the value is defined and successfully parsed, a populated `QuestionnaireResponseItem` with an `answer` is returned.
 * - If parsing fails, the function returns `undefined`.
 *
 * @param qItem - The `QuestionnaireItem` for which to obtain the calculated answer.
 * @param calculatedExpressions - A mapping from `linkId` to array of `CalculatedExpression` objects to be applied.
 * @param instanceId - The id of the innermost repeat group instance that the item is in, if any.
 * @returns A constructed `QuestionnaireResponseItem`, or `undefined` if no valid expression or answer exists.
 */
function constructItemFromCalculatedExpression(
  qItem: QuestionnaireItem,
  calculatedExpressions: Record<string, CalculatedExpression[]>,
  instanceId: string | undefined
): QuestionnaireResponseItem | undefined {
  const calcExpressionFromItem = calculatedExpressions[qItem.linkId]?.find(
    (calcExpression) => calcExpression.from === 'item'
  );

  // No calcExpressionFromItem or calcExpressionFromItem.value is undefined, return undefined (do not change existing QR item)
  const calculatedValue =
    calcExpressionFromItem && getValueInInstance(calcExpressionFromItem, instanceId);
  if (calculatedValue === undefined) {
    return;
  }
  const generatedAnswerKey = generateCalculatedExpressionsAnswerKey(qItem.linkId);
  const value = getCalculatedAnswerValue(calculatedValue, qItem.repeats);

  // calcExpressionFromItem.value is null, return empty item
  if (value === null) {
    return createEmptyQrItem(qItem, generatedAnswerKey);
  }

  if (qItem.linkId === 'quantity-field-ucum') {
    console.log(calculatedExpressions, generatedAnswerKey);
  }

  const values = Array.isArray(value) ? value : [value];
  const answers: QuestionnaireResponseItemAnswer[] = [];
  for (const [index, value] of values.entries()) {
    const parsedAnswer = parseValueToAnswer(qItem, value);
    if (!parsedAnswer) return;
    // Include the index so each answer is distinct even with deterministic ID generators.
    answers.push({
      id: index === 0 ? generatedAnswerKey : `${generatedAnswerKey}-${index}`,
      ...parsedAnswer
    });
  }
  return {
    ...createEmptyQrItem(qItem, generatedAnswerKey),
    ...(answers.length > 0 && { answer: answers })
  };
}

function applyCalculatedExpressionValuesInNonLeafItem(
  qItem: QuestionnaireItem,
  qrItem: QuestionnaireResponseItem | null,
  calculatedExpressions: Record<string, CalculatedExpression[]>,
  instanceId: string | undefined
): QuestionnaireResponseItem | null {
  const constructedItemFromCalculatedExpression = constructItemFromCalculatedExpression(
    qItem,
    calculatedExpressions,
    instanceId
  );

  // If no constructed item, return previous item if it exists
  if (!constructedItemFromCalculatedExpression) {
    return qrItem ?? null;
  }

  // Existing qrItem has child items, merge them with the constructed item
  const existingChildItems = qrItem?.item ?? [];
  return {
    ...constructedItemFromCalculatedExpression,
    ...(existingChildItems.length > 0 && { item: existingChildItems })
  };
}

function applyCalculatedExpressionValuesInLeafItem(
  qItem: QuestionnaireItem,
  qrItem: QuestionnaireResponseItem | null,
  calculatedExpressions: Record<string, CalculatedExpression[]>,
  instanceId: string | undefined
): QuestionnaireResponseItem | null {
  const constructedItemFromCalculatedExpression = constructItemFromCalculatedExpression(
    qItem,
    calculatedExpressions,
    instanceId
  );

  // If no constructed item, return previous item if it exists
  if (!constructedItemFromCalculatedExpression) {
    return qrItem ?? null;
  }

  // Return constructed item as the new qrItem
  return constructedItemFromCalculatedExpression;
}

function objMatchesCoding(coding: Coding | undefined, obj: any): boolean {
  if (!coding || !obj || typeof obj !== 'object') {
    return false;
  }

  return (
    obj &&
    obj.code === coding.code &&
    obj.display === coding.display &&
    obj.system === coding.system
  );
}

function getMatchingAnswerFromAnswerOptions(
  answerOptions: QuestionnaireItemAnswerOption[],
  value: any
): QuestionnaireResponseItemAnswer | null {
  for (const option of answerOptions) {
    // Handle answerOption.valueInteger
    if ('valueInteger' in option && option.valueInteger === value) {
      return { valueInteger: option.valueInteger };
    }

    // Handle answerOption.valueDate
    if ('valueDate' in option && option.valueDate === value) {
      return { valueDate: option.valueDate };
    }

    // Handle answerOption.valueTime
    if ('valueTime' in option && option.valueTime === value) {
      return { valueTime: option.valueTime };
    }

    // Handle answerOption.valueString
    if ('valueString' in option && option.valueString === value) {
      return { valueString: option.valueString };
    }

    // Handle answerOption.valueCoding
    if ('valueCoding' in option) {
      if (
        option.valueCoding &&
        // Handle case where value matches the whole valueCoding object
        (objMatchesCoding(option.valueCoding, value) ||
          // Handle case where value.code matches valueCoding.code
          option.valueCoding?.code === value.code ||
          // Handle case where value matches valueCoding.code
          option.valueCoding?.code === value ||
          // Handle case where value.display matches valueCoding.display
          option.valueCoding?.display === value.display ||
          // Handle case where value matches valueCoding.display
          option.valueCoding?.display === value)
      ) {
        return { valueCoding: getRelevantCodingProperties(option.valueCoding) };
      }
    }
  }

  // FIXME No support for valueReference

  return null;
}

// duplicate functions in sdc-populate
export function parseValueToAnswer(
  qItem: QuestionnaireItem,
  value: any
): QuestionnaireResponseItemAnswer | null {
  // Boolean support
  if (qItem.type === 'boolean' && typeof value === 'boolean') {
    return { valueBoolean: value };
  }

  // Decimal support
  if (qItem.type === 'decimal' && typeof value === 'number') {
    // Handle precision if available
    const precision = getDecimalPrecision(qItem);
    if (typeof precision === 'number') {
      value = parseFloat(value.toFixed(precision));
    }

    return { valueDecimal: value };
  }

  // Integer support
  if (qItem.type === 'integer' && typeof value === 'number') {
    return { valueInteger: value };
  }

  // Date support
  if (qItem.type === 'date' && typeof value === 'string' && checkIsDateTime(value)) {
    return { valueDate: value };
  }

  // DateTime support
  if (qItem.type === 'dateTime' && typeof value === 'string' && checkIsDateTime(value)) {
    return { valueDateTime: value };
  }

  // Time support
  if (qItem.type === 'time' && typeof value === 'string' && checkIsTime(value)) {
    return { valueTime: value };
  }

  // String and text support
  if (qItem.type === 'string' || (qItem.type === 'text' && typeof value === 'string')) {
    return { valueString: value };
  }

  // Url support
  if (qItem.type === 'url' && typeof value === 'string') {
    return { valueUri: value };
  }

  // Choice and open-choice support
  if (qItem.type === 'choice' || qItem.type === 'open-choice') {
    // Handle answerOption matching
    if (qItem.answerOption) {
      const matchingAnswer = getMatchingAnswerFromAnswerOptions(qItem.answerOption, value);
      if (matchingAnswer) {
        return matchingAnswer;
      }
    }

    // Handle answerValueSet matching
    if (qItem.answerValueSet) {
      const { cachedValueSetCodings, processedValueSets } = questionnaireStore.getState();

      const codings = getCodingsForAnswerValueSet(
        qItem.answerValueSet,
        cachedValueSetCodings,
        processedValueSets
      );
      const matchingAnswer = getMatchingAnswerFromAnswerOptions(
        convertCodingsToAnswerOptions(codings),
        value
      );
      if (matchingAnswer) {
        return matchingAnswer;
      }
      //If no matching answer is found, then we return the value as it is
      else {
        // if it is an object so that Calculated Expressions can retain the selected choice option.
        // value may be read live off a source resource via FHIRPath (e.g. %patient...), so any
        // extension on it is scoped to that resource's own context and is not necessarily
        // conformant on a QuestionnaireResponse answer - strip it.
        if (typeof value === 'object' && value !== null) {
          return { valueCoding: getRelevantCodingProperties(value, { includeExtension: false }) };
        }
        // if it is a string from the choice field, return as it is
        else if (typeof value === 'string') {
          return { valueString: value };
        }
      }
    }
  }

  // FIXME No support for Attachment and Reference

  // Quantity support
  if (qItem.type === 'quantity') {
    if (typeof value === 'number') {
      // Handle precision if available
      const precision = getDecimalPrecision(qItem);
      if (typeof precision === 'number') {
        value = parseFloat(value.toFixed(precision));
      }

      const quantityUnit = getQuantityUnit(qItem);

      return {
        valueQuantity: {
          value,
          ...(quantityUnit?.valueCoding?.code && { unit: quantityUnit.valueCoding.display }),
          ...(quantityUnit?.valueCoding?.system && { system: quantityUnit.valueCoding.system }),
          ...(quantityUnit?.valueCoding?.code && { code: quantityUnit.valueCoding.code })
        }
      };
    }

    // In this case value is expected to be a Quantity object
    if (typeof value === 'object') {
      if (checkIsQuantity(value)) {
        // value is read live off a source resource via FHIRPath, so any extension on it is
        // scoped to that resource's own context and is not necessarily conformant on a
        // QuestionnaireResponse answer
        return {
          valueQuantity: {
            value: value.value,
            ...(value.comparator && { comparator: value.comparator }),
            ...(value.unit && { unit: value.unit }),
            ...(value.system && { system: value.system }),
            ...(value.code && { code: value.code })
          }
        };
      }
    }
  }

  return null;
}

/**
 * Check if an answer is a datetime in the format YYYY, YYYY-MM, YYYY-MM-DD, YYYY-MM-DDThh:mm:ss+zz:zz
 *
 * @author Sean Fong
 */
export function checkIsDateTime(value: string): boolean {
  const acceptedFormats = ['YYYY', 'YYYY-MM', 'YYYY-MM-DD', 'YYYY-MM-DDTHH:mm:ssZ'];
  const formattedDate = dayjs(value).format();
  return dayjs(formattedDate, acceptedFormats, true).isValid();
}

/**
 * Check if an answer is in a  time format - Regex: ([01][0-9]|2[0-3]):[0-5][0-9]:([0-5][0-9]|60)(\.[0-9]+)?
 *
 * @author Sean Fong
 */
export function checkIsTime(value: string): boolean {
  const timeRegex = /^([01][0-9]|2[0-3]):[0-5][0-9]:([0-5][0-9]|60)(\.[0-9]+)?$/;
  return timeRegex.test(value);
}

/**
 * Check if an object is a FHIR Quantity. For our use case, `value` must be present (number). `unit`, `system`, and `code` are optional.
 * If a code for the unit is present, the system SHALL also be present. See https://www.hl7.org/fhir/R4/datatypes.html#Quantity constraints.
 *
 * @author Sean Fong
 */
export function checkIsQuantity(obj: unknown): obj is Quantity {
  if (typeof obj !== 'object' || obj === null) {
    return false;
  }

  const quantity = obj as Partial<Quantity>;

  // value must exist and be a number
  if (typeof quantity.value !== 'number') {
    return false;
  }

  // unit/system/code are optional, but if present must be strings
  if (
    (quantity.unit !== undefined && typeof quantity.unit !== 'string') ||
    (quantity.system !== undefined && typeof quantity.system !== 'string') ||
    (quantity.code !== undefined && typeof quantity.code !== 'string')
  ) {
    return false;
  }

  // if code is present, system must also be present
  if (quantity.code !== undefined && quantity.system === undefined) {
    return false;
  }

  return true;
}

/**
 * Evaluate calculated expressions with chaining support.
 * Iteratively evaluates calculated expressions until no more changes occur, ensuring that chained expressions are properly resolved.
 */
export async function processCalculatedExpressions(
  questionnaire: Questionnaire,
  questionnaireResponse: QuestionnaireResponse,
  questionnaireItemMap: Record<string, Omit<QuestionnaireItem, 'item'>>,
  calculatedExpressions: Record<string, CalculatedExpression[]>,
  variables: Variables,
  existingFhirPathContext: Record<string, any>,
  existingFhirPathTerminologyCache: Record<string, any>,
  itemPreferredTerminologyServers: Record<string, string>,
  defaultTerminologyServerUrl: string
): Promise<{
  updatedResponse: QuestionnaireResponse;
  updatedCalculatedExpressions: Record<string, CalculatedExpression[]>;
}> {
  let currentResponse = structuredClone(questionnaireResponse);
  let previousCalculatedExpressions = structuredClone(calculatedExpressions);
  let currentCalculatedExpressions = structuredClone(calculatedExpressions);

  let hasChanges = true;
  let iterationCount = 0;
  const maxIterations = 10; // Prevent infinite loops

  // Loop to chain calculated expression updates until stable or limit reached
  while (hasChanges && iterationCount < maxIterations) {
    iterationCount++;
    hasChanges = false;

    // Create updated FHIRPath context for current iteration
    const fhirPathEvalResult = await createFhirPathContext(
      currentResponse,
      questionnaire,
      variables,
      existingFhirPathContext,
      existingFhirPathTerminologyCache,
      defaultTerminologyServerUrl
    );
    const { fhirPathContext: updatedFhirPathContext, itemScopes } = fhirPathEvalResult;

    // Evaluate calculated expressions with current context
    const { calculatedExpsIsUpdated, updatedCalculatedExpressions } =
      await evaluateCalculatedExpressionsFhirPath(
        updatedFhirPathContext,
        existingFhirPathTerminologyCache,
        currentCalculatedExpressions,
        defaultTerminologyServerUrl,
        itemScopes
      );
    currentCalculatedExpressions = updatedCalculatedExpressions;

    if (calculatedExpsIsUpdated) {
      hasChanges = true;

      // Apply calculated expression values directly to the response
      currentResponse = await applyCalculatedExpressionValuesToResponse(
        questionnaire,
        currentResponse,
        questionnaireItemMap,
        previousCalculatedExpressions,
        currentCalculatedExpressions,
        itemPreferredTerminologyServers,
        defaultTerminologyServerUrl
      );

      // Update previousCalculatedExpressions for the next iteration
      previousCalculatedExpressions = structuredClone(currentCalculatedExpressions);
    }

    // Repeat group instances the calculated values have not been written into yet (e.g. an instance
    // the user just added) get the current values, even though the values have not changed
    const newInstancesResult = await applyCalculatedExpressionValuesToNewInstances(
      questionnaire,
      currentResponse,
      questionnaireItemMap,
      currentCalculatedExpressions,
      itemPreferredTerminologyServers,
      defaultTerminologyServerUrl
    );
    currentCalculatedExpressions = newInstancesResult.updatedCalculatedExpressions;
    if (newInstancesResult.isUpdated) {
      hasChanges = true;
      currentResponse = newInstancesResult.updatedResponse;
    }
  }

  if (iterationCount >= maxIterations) {
    console.warn(
      'Calculated expression chaining reached maximum iterations. Possible circular dependency detected.'
    );
  }

  return {
    updatedResponse: currentResponse,
    updatedCalculatedExpressions: currentCalculatedExpressions
  };
}

interface NewInstanceFill {
  qItem: QuestionnaireItem;
  instances: QuestionnaireResponseItem[];
  index: number;
  linkIds: string[];
}

/**
 * Writes the current calculated values into repeat group instances they have not been written into
 * yet, e.g. an instance the user added after the values were calculated.
 *
 * Calculated values are otherwise only written when they change, so a user's edit to an editable
 * calculated answer is not overwritten by an unrelated update. A new instance would never get the
 * values until they change again. Each calculated expression keeps the ids of the instances it has
 * seen in `appliedInstanceIds`:
 * - An instance seen for the first time gets the current value, unless it already has an answer for
 *   the item (e.g. the user typed into the calculated item first, or the value was written when it
 *   changed).
 * - An instance seen before is left alone, so an answer the user cleared stays cleared.
 *
 * Only instances with an id are handled - the response store gives every repeat group instance an id
 * (see `assignRepeatIds()`).
 *
 * @author Leonie Dickson
 */
export async function applyCalculatedExpressionValuesToNewInstances(
  questionnaire: Questionnaire,
  questionnaireResponse: QuestionnaireResponse,
  questionnaireItemMap: Record<string, Omit<QuestionnaireItem, 'item'>>,
  calculatedExpressions: Record<string, CalculatedExpression[]>,
  itemPreferredTerminologyServers: Record<string, string>,
  defaultTerminologyServerUrl: string
): Promise<{
  isUpdated: boolean;
  updatedResponse: QuestionnaireResponse;
  updatedCalculatedExpressions: Record<string, CalculatedExpression[]>;
}> {
  const updatedResponse = structuredClone(questionnaireResponse);
  const fills: NewInstanceFill[] = [];
  const seenInstanceIds: Record<string, string[]> = {};
  const newlyAppliedInstanceIds: Record<string, string[]> = {};

  function getCalcExpressionFromItem(linkId: string): CalculatedExpression | undefined {
    return calculatedExpressions[linkId]?.find((calcExpression) => calcExpression.from === 'item');
  }

  function collectFills(qItems: QuestionnaireItem[], qrItems: QuestionnaireResponseItem[]) {
    for (const qItem of qItems) {
      const matchingQrItems = qrItems.filter((qrItem) => qrItem.linkId === qItem.linkId);
      if (matchingQrItems.length === 0) {
        continue;
      }

      if (qItem.type === 'group' && qItem.repeats) {
        const calculatedLinkIds = getInstanceCalculatedLinkIds(qItem).filter(
          (linkId) => getCalcExpressionFromItem(linkId)?.value !== undefined
        );

        for (const instance of matchingQrItems) {
          if (instance.id && calculatedLinkIds.length > 0) {
            const linkIdsToFill: string[] = [];
            for (const linkId of calculatedLinkIds) {
              const calcExpression = getCalcExpressionFromItem(linkId);
              const value = calcExpression && getValueInInstance(calcExpression, instance.id);
              if (value === undefined) {
                continue;
              }

              (seenInstanceIds[linkId] ??= []).push(instance.id);

              if (calcExpression?.appliedInstanceIds?.includes(instance.id)) {
                continue;
              }

              (newlyAppliedInstanceIds[linkId] ??= []).push(instance.id);
              if (value !== null && !qrItemContainsLinkId(instance, linkId)) {
                linkIdsToFill.push(linkId);
              }
            }

            if (linkIdsToFill.length > 0) {
              fills.push({
                qItem,
                instances: qrItems,
                index: qrItems.indexOf(instance),
                linkIds: linkIdsToFill
              });
            }
          }

          collectFills(qItem.item ?? [], instance.item ?? []);
        }
        continue;
      }

      for (const qrItem of matchingQrItems) {
        collectFills(qItem.item ?? [], qrItem.item ?? []);
      }
    }
  }

  collectFills(questionnaire.item ?? [], updatedResponse.item ?? []);

  // Remember the instances each value has been written into, dropping instances that are gone
  const updatedCalculatedExpressions = { ...calculatedExpressions };
  for (const [linkId, calcExpressions] of Object.entries(calculatedExpressions)) {
    const calcExpressionFromItem = getCalcExpressionFromItem(linkId);
    if (!calcExpressionFromItem) {
      continue;
    }

    const currentInstanceIds = seenInstanceIds[linkId] ?? [];
    const appliedInstanceIds = [
      ...(calcExpressionFromItem.appliedInstanceIds ?? []).filter((id) =>
        currentInstanceIds.includes(id)
      ),
      ...(newlyAppliedInstanceIds[linkId] ?? [])
    ];
    if (
      appliedInstanceIds.length === 0 &&
      calcExpressionFromItem.appliedInstanceIds === undefined
    ) {
      continue;
    }

    updatedCalculatedExpressions[linkId] = calcExpressions.map((calcExpression) =>
      calcExpression === calcExpressionFromItem
        ? { ...calcExpression, appliedInstanceIds }
        : calcExpression
    );
  }

  if (fills.length === 0) {
    return {
      isUpdated: false,
      updatedResponse: questionnaireResponse,
      updatedCalculatedExpressions
    };
  }

  // Convert UCUM quantity strings once for every value to be written
  const linkIdsToFill = new Set(fills.flatMap((fill) => fill.linkIds));
  const calcExpressionsToFill = await parseAndConvertUcumQuantities(
    Object.fromEntries(
      [...linkIdsToFill].map((linkId) => [linkId, updatedCalculatedExpressions[linkId]])
    ),
    questionnaireItemMap,
    itemPreferredTerminologyServers,
    defaultTerminologyServerUrl
  );

  // Nested instances were collected after their parents - fill them first, so a parent instance
  // carries its filled nested instances along
  for (const fill of [...fills].reverse()) {
    const instance = fill.instances[fill.index];
    const filledInstance = applyCalculatedExpressionValuesRecursive(
      fill.qItem,
      instance,
      Object.fromEntries(fill.linkIds.map((linkId) => [linkId, calcExpressionsToFill[linkId]]))
    );
    if (filledInstance && !Array.isArray(filledInstance)) {
      fill.instances[fill.index] = { ...filledInstance, id: instance.id };
    }
  }

  return { isUpdated: true, updatedResponse, updatedCalculatedExpressions };
}

/**
 * The linkIds of the calculated items in an instance of the given repeat group whose calculated
 * value changed between the previous and the current calculated expressions, by the same rule the
 * engine uses (see `hasCalculatedValueChanged()`).
 *
 * For a component that keeps instances outside the QuestionnaireResponse (unselected gtable rows),
 * which the calculation engine never writes into - see `applyCalculatedValuesToInstance()`.
 */
export function getChangedInstanceCalculatedLinkIds(
  repeatGroupQItem: QuestionnaireItem,
  previousCalculatedExpressions: Record<string, CalculatedExpression[]>,
  currentCalculatedExpressions: Record<string, CalculatedExpression[]>
): string[] {
  const descendantQItems = new Map<string, QuestionnaireItem>();
  function collect(qItems: QuestionnaireItem[]) {
    for (const qItem of qItems) {
      descendantQItems.set(qItem.linkId, qItem);
      collect(qItem.item ?? []);
    }
  }
  collect(repeatGroupQItem.item ?? []);

  return getInstanceCalculatedLinkIds(repeatGroupQItem).filter(
    (linkId) =>
      // An expression with a value per instance is only evaluated for the instances in the response
      !currentCalculatedExpressions[linkId]?.some(
        (calcExpression) => calcExpression.from === 'item' && calcExpression.instanceValues
      ) &&
      hasCalculatedValueChanged(
        previousCalculatedExpressions[linkId],
        currentCalculatedExpressions[linkId],
        descendantQItems.get(linkId)?.repeats
      )
  );
}

/**
 * Write the current values of the given calculated items into an instance of a repeat group that is
 * kept outside the QuestionnaireResponse (e.g. an unselected gtable row), the same way the
 * calculation engine writes them into the instances in the response. Values that need a terminology
 * server (quantities with UCUM unit strings) are not written.
 *
 * The instance is not mutated. Returns null if the instance is left with no items or answers, same
 * as the engine drops such instances.
 */
export function applyCalculatedValuesToInstance(
  repeatGroupQItem: QuestionnaireItem,
  instance: QuestionnaireResponseItem,
  calculatedExpressions: Record<string, CalculatedExpression[]>,
  linkIds: string[]
): QuestionnaireResponseItem | null {
  const calcExpressionsToApply = Object.fromEntries(
    linkIds.flatMap((linkId) =>
      calculatedExpressions[linkId] ? [[linkId, calculatedExpressions[linkId]]] : []
    )
  );

  // applyCalculatedExpressionValuesRecursive updates the instance's items in place
  const updatedInstance = applyCalculatedExpressionValuesRecursive(
    repeatGroupQItem,
    structuredClone(instance),
    calcExpressionsToApply
  );
  if (
    !updatedInstance ||
    Array.isArray(updatedInstance) ||
    !qrItemHasItemsOrAnswer(updatedInstance)
  ) {
    return null;
  }

  return { ...updatedInstance, ...(instance.id && { id: instance.id }) };
}

/**
 * The linkIds of the calculated items that belong to an instance of the given repeat group - its
 * descendants, except those inside a nested repeat group, which belong to the nested instances.
 */
function getInstanceCalculatedLinkIds(repeatGroupQItem: QuestionnaireItem): string[] {
  const linkIds: string[] = [];

  function collect(qItems: QuestionnaireItem[]) {
    for (const qItem of qItems) {
      if (qItem.type === 'group' && qItem.repeats) {
        continue;
      }
      linkIds.push(qItem.linkId);
      collect(qItem.item ?? []);
    }
  }

  collect(repeatGroupQItem.item ?? []);
  return linkIds;
}

function qrItemContainsLinkId(qrItem: QuestionnaireResponseItem, linkId: string): boolean {
  return (
    (qrItem.item ?? []).some(
      (childQrItem) => childQrItem.linkId === linkId || qrItemContainsLinkId(childQrItem, linkId)
    ) ||
    (qrItem.answer ?? []).some((answer) =>
      (answer.item ?? []).some(
        (childQrItem) => childQrItem.linkId === linkId || qrItemContainsLinkId(childQrItem, linkId)
      )
    )
  );
}

/**
 * Generates a unique repeat ID for a calculated expression answer.
 *
 * @param linkId - The item's linkId.
 * @returns A unique calculatedExpression ID.
 */
export function generateCalculatedExpressionsAnswerKey(linkId: string): string {
  return `${linkId}-calculatedExpression-${nanoid()}`;
}

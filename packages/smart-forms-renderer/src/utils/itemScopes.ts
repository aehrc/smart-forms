/*
 * Copyright 2026 Commonwealth Scientific and Industrial Research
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

import type {
  Questionnaire,
  QuestionnaireItem,
  QuestionnaireResponse,
  QuestionnaireResponseItem
} from 'fhir/r4';
import type { Variables } from '../interfaces';
import { evaluateLinkIdVariables } from './fhirpath';
import {
  getFhirPathVariables,
  getXFhirQueryVariables
} from './questionnaireStoreUtils/extractVariables';

/**
 * The names an item's expressions can read. SDC makes a name visible on the item that declares it and on that
 * item's descendants. A descendant can declare the name again, which hides the outer value.
 * See https://hl7.org/fhir/uv/sdc/STU4/expressions.html#variable
 */
export interface ItemScope {
  /**
   * Visible names and their values. For an item in a repeating group, these are the values in the last repetition (or
   * in a blank one if there are none), for expressions that only keep one result per linkId.
   */
  context: Record<string, any>;

  /** Set for items in a repeating group: the values in a repetition without any answers. */
  blankContext?: Record<string, any>;

  /**
   * Set for items in a repeating group: the values in each repetition, in the order of the response.
   * `id` is the id of the innermost repeating group instance, which is unique across the response.
   */
  repetitions?: { id: string | undefined; context: Record<string, any> }[];

  /** Whether the item is in a repeating group that is itself in a repeating group. */
  isInNestedRepeatGroup: boolean;

  /** Names declared within a repeating group, whose values can differ between repetitions. */
  repetitionNames: string[];
}

export type ItemScopes = Map<string, ItemScope>;

/** An item's position in the response. An item in a repeating group has one per repetition. */
interface Occurrence {
  id: string | undefined;
  qrItem: QuestionnaireResponse | QuestionnaireResponseItem | undefined;
  context: Record<string, any>;
}

/**
 * Creates the scope of every item, evaluating the FHIRPath variables that items declare.
 * Items are visited parents before children, so a variable can read its ancestors' names.
 *
 * @param rootContext - Names visible to the whole form, including the results of all x-fhir-query variables
 */
export async function createItemScopes(
  questionnaire: Questionnaire,
  questionnaireResponse: QuestionnaireResponse,
  variables: Variables,
  rootContext: Record<string, any>,
  fhirPathTerminologyCache: Record<string, any>,
  terminologyServerUrl: string
): Promise<ItemScopes> {
  const itemScopes: ItemScopes = new Map();

  async function visitItem(
    qItem: QuestionnaireItem,
    parents: Occurrence[],
    blankParent: Occurrence | null,
    parentRepetitionNames: string[],
    parentIsInNestedRepeatGroup: boolean
  ) {
    const queryResults = getItemQueryResults(questionnaire, qItem, rootContext);
    const itemVariables = variables.fhirPathVariables[qItem.linkId] ?? [];

    async function createOccurrence(
      parent: Occurrence,
      qrItem: QuestionnaireResponseItem | undefined,
      id: string | undefined
    ): Promise<Occurrence> {
      if (itemVariables.length === 0 && Object.keys(queryResults).length === 0) {
        return { id, qrItem, context: parent.context };
      }

      const { fhirPathContext } = await evaluateLinkIdVariables(
        qItem.linkId,
        variables.fhirPathVariables,
        { ...parent.context, ...queryResults },
        fhirPathTerminologyCache,
        terminologyServerUrl,
        qrItem
      );
      return { id, qrItem, context: fhirPathContext };
    }

    const isRepeatGroup = qItem.type === 'group' && !!qItem.repeats;
    const occurrences: Occurrence[] = [];
    for (const parent of parents) {
      const qrItems = getChildQrItems(parent.qrItem).filter(
        (childQrItem) => childQrItem.linkId === qItem.linkId
      );

      if (isRepeatGroup) {
        for (const qrItem of qrItems) {
          occurrences.push(await createOccurrence(parent, qrItem, qrItem.id));
        }
      } else {
        occurrences.push(await createOccurrence(parent, qrItems[0], parent.id));
      }
    }

    const isInRepeatGroup = isRepeatGroup || !!blankParent;
    const blankOccurrence = isInRepeatGroup
      ? await createOccurrence(blankParent ?? parents[0], undefined, undefined)
      : null;

    const isInNestedRepeatGroup = parentIsInNestedRepeatGroup || (isRepeatGroup && !!blankParent);
    const repetitionNames = isInRepeatGroup
      ? [...parentRepetitionNames, ...itemVariables.flatMap(({ name }) => (name ? [name] : []))]
      : [];

    itemScopes.set(qItem.linkId, {
      context: (occurrences[occurrences.length - 1] ?? blankOccurrence ?? parents[0]).context,
      repetitionNames,
      isInNestedRepeatGroup,
      ...(blankOccurrence && {
        blankContext: blankOccurrence.context,
        repetitions: occurrences.map(({ id, context }) => ({ id, context }))
      })
    });

    for (const childQItem of qItem.item ?? []) {
      await visitItem(
        childQItem,
        occurrences,
        blankOccurrence,
        repetitionNames,
        isInNestedRepeatGroup
      );
    }
  }

  const root: Occurrence = { id: undefined, qrItem: questionnaireResponse, context: rootContext };
  for (const topLevelQItem of questionnaire.item ?? []) {
    await visitItem(topLevelQItem, [root], null, [], false);
  }

  return itemScopes;
}

function getChildQrItems(
  qrItem: QuestionnaireResponse | QuestionnaireResponseItem | undefined
): QuestionnaireResponseItem[] {
  if (!qrItem) {
    return [];
  }

  // A question's child items are within its answers
  const answers = 'answer' in qrItem ? (qrItem.answer ?? []) : [];
  return [...(qrItem.item ?? []), ...answers.flatMap((answer) => answer.item ?? [])];
}

/**
 * Get the results of the x-fhir-query variables an item declares. The renderer does not run these queries - their
 * results are passed in as additionalContext, which has one value per name. If the root uses the same name for
 * something else, that value is not the item's result, so the item gets an empty collection instead of a wrong value.
 */
function getItemQueryResults(
  questionnaire: Questionnaire,
  qItem: QuestionnaireItem,
  rootContext: Record<string, any>
): Record<string, any> {
  const queryResults: Record<string, any> = {};
  for (const { name, expression } of getXFhirQueryVariables(qItem.extension ?? [])) {
    if (name) {
      queryResults[name] = rootUsesNameForOtherValue(questionnaire, name, expression)
        ? []
        : (rootContext[name] ?? []);
    }
  }

  return queryResults;
}

function rootUsesNameForOtherValue(
  questionnaire: Questionnaire,
  name: string,
  query: string | undefined
): boolean {
  const extensions = questionnaire.extension ?? [];

  const isLaunchContextName = extensions.some(
    (extension) =>
      extension.url ===
        'http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-launchContext' &&
      extension.extension?.some(
        (ext) => ext.url === 'name' && (ext.valueId ?? ext.valueCoding?.code) === name
      )
  );

  return (
    isLaunchContextName ||
    getFhirPathVariables(extensions).some((variable) => variable.name === name) ||
    getXFhirQueryVariables(extensions).some(
      (variable) => variable.name === name && variable.expression !== query
    )
  );
}

/**
 * Get the context to evaluate an item's expression with, when the expression has one result per linkId.
 * Falls back to the root context, e.g. for an expression that is not declared on an item.
 */
export function getItemContext(
  itemScopes: ItemScopes | undefined,
  linkId: string | undefined,
  rootContext: Record<string, any>
): Record<string, any> {
  return (linkId !== undefined && itemScopes?.get(linkId)?.context) || rootContext;
}

/**
 * Get the scope of an item if its expression can have a different result in each repetition of a repeating group, i.e. if
 * it reads a variable declared within the group. Returns null if one evaluation is enough.
 */
export function getRepetitionScope(
  itemScopes: ItemScopes | undefined,
  linkId: string | undefined,
  expression: string
): Required<ItemScope> | null {
  const scope = linkId !== undefined ? itemScopes?.get(linkId) : undefined;
  if (!scope?.repetitions || !scope.blankContext) {
    return null;
  }

  return scope.repetitionNames.some((name) => expressionUsesVariable(expression, name))
    ? { ...scope, repetitions: scope.repetitions, blankContext: scope.blankContext }
    : null;
}

/** Check if a FHIRPath expression uses an environment variable, written as %name or %`name`. */
function expressionUsesVariable(expression: string, variableName: string): boolean {
  const escapedName = variableName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`%(${escapedName}(?![A-Za-z0-9_])|\`${escapedName}\`)`).test(expression);
}

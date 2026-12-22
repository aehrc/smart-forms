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

import type { Questionnaire, QuestionnaireResponse } from 'fhir/r4';
import {
  cacheTerminologyResult,
  createFhirPathContext,
  handleFhirPathResult,
  isExpressionCached
} from './fhirpath';
import fhirpath from 'fhirpath';
import { deepEqual } from 'fast-equals';
import fhirpath_r4_model from 'fhirpath/fhir-context/r4';
import type {
  EnableWhenExpressions,
  EnableWhenRepeatExpression,
  EnableWhenSingleExpression
} from '../interfaces/enableWhen.interface';
import type { Variables } from '../interfaces';
import type { ItemScopes } from './itemScopes';
import { getItemContext, getRepetitionScope } from './itemScopes';

interface EvaluateInitialEnableWhenExpressionsParams {
  initialResponse: QuestionnaireResponse;
  questionnaire: Questionnaire;
  enableWhenExpressions: EnableWhenExpressions;
  variables: Variables;
  existingFhirPathContext: Record<string, any>;
  fhirPathTerminologyCache: Record<string, any>;
  terminologyServerUrl: string;
}

export async function evaluateInitialEnableWhenExpressions(
  params: EvaluateInitialEnableWhenExpressionsParams
): Promise<{
  initialEnableWhenExpressions: EnableWhenExpressions;
  updatedFhirPathContext: Record<string, any>;
  fhirPathTerminologyCache: Record<string, any>;
}> {
  const {
    initialResponse,
    questionnaire,
    enableWhenExpressions,
    variables,
    existingFhirPathContext,
    terminologyServerUrl
  } = params;
  let { fhirPathTerminologyCache } = params;

  const initialEnableWhenExpressions: EnableWhenExpressions = {
    ...enableWhenExpressions
  };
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

  const initialEnableWhenSingleExpressions = await evaluateEnableWhenSingleExpressions(
    initialEnableWhenExpressions.singleExpressions,
    updatedFhirPathContext,
    fhirPathTerminologyCache,
    terminologyServerUrl,
    itemScopes
  );

  const initialEnableWhenRepeatExpressions = await evaluateEnableWhenRepeatExpressions(
    initialEnableWhenExpressions.repeatExpressions,
    updatedFhirPathContext,
    terminologyServerUrl,
    itemScopes
  );

  return {
    initialEnableWhenExpressions: {
      singleExpressions: initialEnableWhenSingleExpressions.updatedExpressions,
      repeatExpressions: initialEnableWhenRepeatExpressions.updatedExpressions
    },
    updatedFhirPathContext,
    fhirPathTerminologyCache
  };
}

async function evaluateEnableWhenSingleExpressions(
  enableWhenSingleExpressions: Record<string, EnableWhenSingleExpression>,
  updatedFhirPathContext: Record<string, any>,
  fhirPathTerminologyCache: Record<string, any>,
  terminologyServerUrl: string,
  itemScopes: ItemScopes | undefined
): Promise<{
  updatedExpressions: Record<string, EnableWhenSingleExpression>;
  isUpdated: boolean;
}> {
  let isUpdated = false;
  for (const linkId in enableWhenSingleExpressions) {
    const initialValue = enableWhenSingleExpressions[linkId].isEnabled;
    const expression = enableWhenSingleExpressions[linkId].expression;

    if (isExpressionCached(expression, fhirPathTerminologyCache)) {
      continue;
    }

    // Evaluate each repetition of a repeating group if its result can differ. isEnabled is then the result for a
    // repetition without any answers, which is not in the response yet.
    // enabledIndexes can't tell apart the instances of a nested repeating group, so those share one result.
    const itemRepetitionScope = getRepetitionScope(itemScopes, linkId, expression);
    const repetitionScope = itemRepetitionScope?.isInNestedRepeatGroup ? null : itemRepetitionScope;
    if (repetitionScope) {
      const previousIndexes = enableWhenSingleExpressions[linkId].enabledIndexes;
      const enabledIndexes: boolean[] = [];
      for (const [index, { context }] of repetitionScope.repetitions.entries()) {
        try {
          const result = await handleFhirPathResult(
            fhirpath.evaluate({}, expression, context, fhirpath_r4_model, {
              async: true,
              terminologyUrl: terminologyServerUrl
            })
          );
          enabledIndexes.push(result[0] === true);
        } catch (e) {
          console.warn(e.message, `LinkId: ${linkId}\nExpression: ${expression}`);
          enabledIndexes.push(previousIndexes?.[index] ?? false);
        }
      }

      if (!deepEqual(previousIndexes, enabledIndexes)) {
        enableWhenSingleExpressions[linkId].enabledIndexes = enabledIndexes;
        isUpdated = true;
      }
    }

    try {
      const fhirPathResult = fhirpath.evaluate(
        {},
        expression,
        repetitionScope?.blankContext ?? getItemContext(itemScopes, linkId, updatedFhirPathContext),
        fhirpath_r4_model,
        {
          async: true,
          terminologyUrl: terminologyServerUrl
        }
      );
      const result = await handleFhirPathResult(fhirPathResult);

      // If fhirPathResult is an async terminology call, cache the result
      if (fhirPathResult instanceof Promise) {
        cacheTerminologyResult(expression, result, fhirPathTerminologyCache);
      }

      // Update enableWhenExpressions if length of result array > 0
      // Only update when current isEnabled value is different from the result, otherwise it will result in an infinite loop as per issue #733
      if (result.length > 0 && initialValue !== result[0] && typeof result[0] === 'boolean') {
        enableWhenSingleExpressions[linkId].isEnabled = result[0];
        isUpdated = true;
      }

      // Update isEnabled value to false if no result is returned
      if (result.length === 0 && initialValue !== false) {
        enableWhenSingleExpressions[linkId].isEnabled = false;
        isUpdated = true;
      }

      // handle intersect edge case - evaluate() returns empty array if result is false
      if (
        enableWhenSingleExpressions[linkId].expression.includes('intersect') &&
        result.length === 0 &&
        initialValue !== false
      ) {
        enableWhenSingleExpressions[linkId].isEnabled = false;
        isUpdated = true;
      }
    } catch (e) {
      console.warn(
        e.message,
        `LinkId: ${linkId}\nExpression: ${enableWhenSingleExpressions[linkId].expression}`
      );
    }
  }

  return { updatedExpressions: enableWhenSingleExpressions, isUpdated };
}

async function getNumOfEnableWhenExpressionItemInstances(
  enableWhenExpression: EnableWhenRepeatExpression,
  fhirPathContext: Record<string, any>,
  terminologyServerUrl: string
) {
  const fhirPathResult = fhirpath.evaluate(
    {},
    `%resource.descendants().where(linkId = '${enableWhenExpression.parentLinkId}').count()`,
    fhirPathContext,
    fhirpath_r4_model,
    {
      async: true,
      terminologyUrl: terminologyServerUrl
    }
  );
  const result = await handleFhirPathResult(fhirPathResult);

  return typeof result[0] === 'number' ? result[0] : null;
}

async function evaluateEnableWhenRepeatExpressions(
  enableWhenRepeatExpressions: Record<string, EnableWhenRepeatExpression>,
  fhirPathContext: Record<string, any>,
  terminologyServerUrl: string,
  itemScopes: ItemScopes | undefined
): Promise<{
  updatedExpressions: Record<string, EnableWhenRepeatExpression>;
  isUpdated: boolean;
}> {
  let aggregatedUpdated = false;
  for (const linkId in enableWhenRepeatExpressions) {
    // Get number of repeat group instances in the QR
    const enableWhenExpression = enableWhenRepeatExpressions[linkId];

    const numOfInstances = await getNumOfEnableWhenExpressionItemInstances(
      enableWhenExpression,
      fhirPathContext,
      terminologyServerUrl
    );
    if (!numOfInstances) {
      continue;
    }

    const lastLinkIdIndex = enableWhenExpression.expression.lastIndexOf('.where(linkId');
    if (lastLinkIdIndex === -1) {
      continue;
    }

    for (let i = 0; i < numOfInstances; i++) {
      const { isEnabled, isUpdated } = await evaluateEnableWhenRepeatExpressionInstance(
        linkId,
        getRepetitionContext(itemScopes, linkId, i, fhirPathContext),
        enableWhenExpression,
        lastLinkIdIndex,
        i,
        terminologyServerUrl
      );

      if (typeof isEnabled === 'boolean') {
        enableWhenRepeatExpressions[linkId].enabledIndexes[i] = isEnabled;
      }

      aggregatedUpdated = aggregatedUpdated || isUpdated;
    }
  }

  return { updatedExpressions: enableWhenRepeatExpressions, isUpdated: aggregatedUpdated };
}

function getRepetitionContext(
  itemScopes: ItemScopes | undefined,
  linkId: string,
  index: number,
  rootContext: Record<string, any>
): Record<string, any> {
  const scope = itemScopes?.get(linkId);
  return scope?.repetitions?.[index]?.context ?? scope?.blankContext ?? rootContext;
}

export async function evaluateEnableWhenRepeatExpressionInstance(
  linkId: string,
  fhirPathContext: Record<string, any>,
  enableWhenRepeatExpression: EnableWhenRepeatExpression,
  lastLinkIdIndex: number,
  instanceIndex: number,
  terminologyServerUrl: string
): Promise<{ isEnabled: boolean | null; isUpdated: boolean }> {
  const expression = enableWhenRepeatExpression.expression;
  const parentLinkId = enableWhenRepeatExpression.parentLinkId;
  const initialValue = enableWhenRepeatExpression.enabledIndexes[instanceIndex];

  const modifiedExpression =
    expression.slice(0, lastLinkIdIndex) +
    `.where(linkId='${parentLinkId}').item[${instanceIndex}]` +
    expression.slice(lastLinkIdIndex);

  let isEnabled = null;
  let isUpdated = false;
  try {
    const fhirPathResult = fhirpath.evaluate(
      {},
      modifiedExpression,
      fhirPathContext,
      fhirpath_r4_model,
      {
        async: true,
        terminologyUrl: terminologyServerUrl
      }
    );
    const result = await handleFhirPathResult(fhirPathResult);

    // Update enableWhenExpressions if length of result array > 0
    // Only update when current isEnabled value is different from the result, otherwise it will result in am infinite loop as per #733
    if (result.length > 0 && initialValue !== result[0] && typeof result[0] === 'boolean') {
      isEnabled = result[0];
      isUpdated = true;
    }

    // Update isEnabled value to false if no result is returned
    if (result.length === 0 && initialValue !== false) {
      isEnabled = false;
      isUpdated = true;
    }

    // handle intersect edge case - evaluate() returns empty array if result is false
    if (expression.includes('intersect') && result.length === 0 && initialValue !== result[0]) {
      isEnabled = false;
      isUpdated = true;
    }
  } catch (e) {
    console.warn(e.message, `LinkId: ${linkId}\nExpression: ${expression}`);
  }

  return { isEnabled, isUpdated };
}

export async function evaluateEnableWhenExpressions(
  fhirPathContext: Record<string, any>,
  fhirPathTerminologyCache: Record<string, any>,
  enableWhenExpressions: EnableWhenExpressions,
  terminologyServerUrl: string,
  itemScopes?: ItemScopes
): Promise<{
  isUpdated: boolean;
  updatedEnableWhenExpressions: EnableWhenExpressions;
}> {
  const updatedEnableWhenExpressions: EnableWhenExpressions = {
    ...enableWhenExpressions
  };

  const updatedEnableWhenSingleExpressions = await evaluateEnableWhenSingleExpressions(
    updatedEnableWhenExpressions.singleExpressions,
    fhirPathContext,
    fhirPathTerminologyCache,
    terminologyServerUrl,
    itemScopes
  );

  const updatedEnableWhenRepeatExpressions = await evaluateEnableWhenRepeatExpressions(
    updatedEnableWhenExpressions.repeatExpressions,
    fhirPathContext,
    terminologyServerUrl,
    itemScopes
  );

  const isUpdated =
    updatedEnableWhenSingleExpressions.isUpdated || updatedEnableWhenRepeatExpressions.isUpdated;

  return {
    isUpdated: isUpdated,
    updatedEnableWhenExpressions: {
      singleExpressions: updatedEnableWhenSingleExpressions.updatedExpressions,
      repeatExpressions: updatedEnableWhenRepeatExpressions.updatedExpressions
    }
  };
}

interface MutateRepeatEnableWhenExpressionInstancesParams {
  questionnaireResponse: QuestionnaireResponse;
  questionnaire: Questionnaire;
  variables: Variables;
  existingFhirPathContext: Record<string, any>;
  fhirPathTerminologyCache: Record<string, any>;
  enableWhenExpressions: EnableWhenExpressions;
  parentRepeatGroupLinkId: string;
  parentRepeatGroupIndex: number;
  actionType: 'add' | 'remove';
  terminologyServerUrl: string;
}

export async function mutateRepeatEnableWhenExpressionInstances(
  params: MutateRepeatEnableWhenExpressionInstancesParams
): Promise<{ updatedEnableWhenExpressions: EnableWhenExpressions; isUpdated: boolean }> {
  const {
    questionnaireResponse,
    questionnaire,
    variables,
    fhirPathTerminologyCache,
    existingFhirPathContext,
    enableWhenExpressions,
    parentRepeatGroupLinkId,
    parentRepeatGroupIndex,
    actionType,
    terminologyServerUrl
  } = params;

  const { repeatExpressions } = enableWhenExpressions;

  const fhirPathEvalResult = await createFhirPathContext(
    questionnaireResponse,
    questionnaire,
    variables,
    existingFhirPathContext,
    fhirPathTerminologyCache,
    terminologyServerUrl
  );

  const { fhirPathContext: updatedFhirPathContext, itemScopes } = fhirPathEvalResult;

  let isUpdated = false;
  for (const linkId in repeatExpressions) {
    if (repeatExpressions[linkId].parentLinkId !== parentRepeatGroupLinkId) {
      continue;
    }

    if (actionType === 'add') {
      const { isEnabled } = await evaluateEnableWhenRepeatExpressionInstance(
        linkId,
        getRepetitionContext(itemScopes, linkId, parentRepeatGroupIndex, updatedFhirPathContext),
        repeatExpressions[linkId],
        repeatExpressions[linkId].expression.lastIndexOf('.where(linkId'),
        parentRepeatGroupIndex,
        terminologyServerUrl
      );

      if (typeof isEnabled === 'boolean') {
        repeatExpressions[linkId].enabledIndexes[parentRepeatGroupIndex] = isEnabled;
      }
    } else if (actionType === 'remove') {
      repeatExpressions[linkId].enabledIndexes.splice(parentRepeatGroupIndex, 1);
    }

    isUpdated = true;
  }

  return { updatedEnableWhenExpressions: enableWhenExpressions, isUpdated };
}

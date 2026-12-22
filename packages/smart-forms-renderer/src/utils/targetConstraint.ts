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
import fhirpath_r4_model from 'fhirpath/fhir-context/r4';
import type { TargetConstraint } from '../interfaces/targetConstraint.interface';
import type { Variables } from '../interfaces';
import type { ItemScopes } from './itemScopes';
import { getItemContext, getRepetitionScope } from './itemScopes';

interface EvaluateInitialTargetConstraintsParams {
  initialResponse: QuestionnaireResponse;
  questionnaire: Questionnaire;
  targetConstraints: Record<string, TargetConstraint>;
  variables: Variables;
  existingFhirPathContext: Record<string, any>;
  fhirPathTerminologyCache: Record<string, any>;
  terminologyServerUrl: string;
}

export async function evaluateInitialTargetConstraints(
  params: EvaluateInitialTargetConstraintsParams
): Promise<{
  initialTargetConstraints: Record<string, TargetConstraint>;
  updatedFhirPathContext: Record<string, any>;
  fhirPathTerminologyCache: Record<string, any>;
}> {
  const {
    initialResponse,
    questionnaire,
    targetConstraints,
    variables,
    existingFhirPathContext,
    terminologyServerUrl
  } = params;
  let { fhirPathTerminologyCache } = params;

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

  for (const key in targetConstraints) {
    const initialValue = targetConstraints[key].isInvalid;
    const expression = targetConstraints[key].valueExpression?.expression;
    if (!expression) {
      continue;
    }

    if (isExpressionCached(expression, fhirPathTerminologyCache)) {
      continue;
    }

    try {
      const { result, isAsync } = await evaluateTargetConstraint(
        targetConstraints[key],
        expression,
        updatedFhirPathContext,
        terminologyServerUrl,
        itemScopes
      );

      // Update targetConstraints if length of result array > 0
      // Per FHIR spec, constraint expressions evaluate to true when the constraint is *met* (valid), so isInvalid = !result
      // Only update when current isInvalid value differs from the new value, otherwise it will result in an infinite loop as per #733
      if (result.length > 0 && initialValue !== !result[0] && typeof result[0] === 'boolean') {
        targetConstraints[key].isInvalid = !result[0];
      }

      // Update isInvalid value to false if no result is returned (intersect handled separately below)
      if (result.length === 0 && !expression.includes('intersect') && initialValue !== false) {
        targetConstraints[key].isInvalid = false;
      }

      // handle intersect edge case - evaluate() returns empty array if result is false (constraint violated)
      if (expression.includes('intersect') && result.length === 0 && initialValue !== true) {
        targetConstraints[key].isInvalid = true;
      }

      // If fhirPathResult is an async terminology call, cache the result
      if (isAsync) {
        cacheTerminologyResult(expression, result, fhirPathTerminologyCache);
      }
    } catch (e) {
      console.warn(e.message, `Target Constraint Key: ${key}\nExpression: ${expression}`);
    }
  }

  return {
    initialTargetConstraints: targetConstraints,
    updatedFhirPathContext,
    fhirPathTerminologyCache
  };
}

/**
 * Evaluates a constraint in the scope of the item that declares it.
 * A constraint has one result, so if it can differ between the repetitions of a repeating group, the result is that of
 * the first repetition that violates it, or of the last repetition if none do.
 */
async function evaluateTargetConstraint(
  targetConstraint: TargetConstraint,
  expression: string,
  rootContext: Record<string, any>,
  terminologyServerUrl: string,
  itemScopes: ItemScopes | undefined
): Promise<{ result: any[]; isAsync: boolean }> {
  const linkId = targetConstraint.declaredOnLinkId;
  const repetitions = getRepetitionScope(itemScopes, linkId, expression)?.repetitions ?? [];
  const contexts =
    repetitions.length > 0
      ? repetitions.map(({ context }) => context)
      : [getItemContext(itemScopes, linkId, rootContext)];

  let result: any[] = [];
  let isAsync = false;
  for (const context of contexts) {
    const fhirPathResult = fhirpath.evaluate({}, expression, context, fhirpath_r4_model, {
      async: true,
      terminologyUrl: terminologyServerUrl
    });
    isAsync = fhirPathResult instanceof Promise;
    result = await handleFhirPathResult(fhirPathResult);

    const isViolated = result.length > 0 ? result[0] === false : expression.includes('intersect');
    if (isViolated) {
      break;
    }
  }

  return { result, isAsync };
}

export async function evaluateTargetConstraints(
  fhirPathContext: Record<string, any>,
  fhirPathTerminologyCache: Record<string, any>,
  targetConstraints: Record<string, TargetConstraint>,
  terminologyServerUrl: string,
  itemScopes?: ItemScopes
): Promise<{
  isUpdated: boolean;
  updatedTargetConstraints: Record<string, TargetConstraint>;
}> {
  let isUpdated = false;
  for (const key in targetConstraints) {
    const initialValue = targetConstraints[key].isInvalid;
    const expression = targetConstraints[key].valueExpression?.expression;
    if (!expression) {
      continue;
    }

    if (isExpressionCached(expression, fhirPathTerminologyCache)) {
      continue;
    }

    try {
      const { result, isAsync } = await evaluateTargetConstraint(
        targetConstraints[key],
        expression,
        fhirPathContext,
        terminologyServerUrl,
        itemScopes
      );

      // Update targetConstraints if length of result array > 0
      // Per FHIR spec, constraint expressions evaluate to true when the constraint is *met* (valid), so isInvalid = !result
      // Only update when current isInvalid value differs from the new value, otherwise it will result in an infinite loop as per #733
      if (result.length > 0 && initialValue !== !result[0] && typeof result[0] === 'boolean') {
        targetConstraints[key].isInvalid = !result[0];
        isUpdated = true;
      }

      // Update isInvalid value to false if no result is returned (intersect handled separately below)
      if (result.length === 0 && !expression.includes('intersect') && initialValue !== false) {
        targetConstraints[key].isInvalid = false;
        isUpdated = true;
      }

      // handle intersect edge case - evaluate() returns empty array if result is false (constraint violated)
      if (expression.includes('intersect') && result.length === 0 && initialValue !== true) {
        targetConstraints[key].isInvalid = true;
        isUpdated = true;
      }

      // If fhirPathResult is an async terminology call, cache the result
      if (isAsync) {
        cacheTerminologyResult(expression, result, fhirPathTerminologyCache);
      }
    } catch (e) {
      console.warn(e.message, `Target Constraint Key: ${key}\nExpression: ${expression}`);
    }
  }

  return {
    isUpdated: isUpdated,
    updatedTargetConstraints: targetConstraints
  };
}

export function readTargetConstraintLocationLinkIds(
  questionnaire: Questionnaire,
  targetConstraints: Record<string, TargetConstraint>
) {
  const targetConstraintLinkIds: Record<string, string[]> = {};
  for (const [targetConstraintKey, targetConstraint] of Object.entries(targetConstraints)) {
    if (targetConstraint.location) {
      // location overrides item-level linkId: resolve via FHIRPath and store the result
      const targetConstraintLinkId = getTargetConstraintLocationLinkId(
        questionnaire,
        targetConstraint.location
      );

      if (targetConstraintLinkId) {
        // Add to targetConstraintLinkIds <linkId, key>
        // If targetConstraintLinkId is not in targetConstraintLinkIds, create an array
        if (targetConstraintLinkIds[targetConstraintLinkId]) {
          targetConstraintLinkIds[targetConstraintLinkId].push(targetConstraintKey);
        } else {
          targetConstraintLinkIds[targetConstraintLinkId] = [targetConstraintKey];
        }

        // Add to targetConstraint.linkId
        targetConstraints[targetConstraintKey].linkId = targetConstraintLinkId;
      }
    } else if (targetConstraint.linkId) {
      // No location — constraint was defined on the item directly, linkId set during extraction
      if (targetConstraintLinkIds[targetConstraint.linkId]) {
        targetConstraintLinkIds[targetConstraint.linkId].push(targetConstraintKey);
      } else {
        targetConstraintLinkIds[targetConstraint.linkId] = [targetConstraintKey];
      }
    }
  }

  return targetConstraintLinkIds;
}

/**
 * Reads a value from a Questionnaire based on a FHIRPath location string.
 * @param questionnaire - The Questionnaire resource.
 * @param location - The FHIRPath location string.
 * @returns - The matched linkId, or null if no match is found.
 */
function getTargetConstraintLocationLinkId(
  questionnaire: Questionnaire,
  location: string
): string | null {
  try {
    const fhirPathResult = fhirpath.evaluate(questionnaire, location, {}, fhirpath_r4_model, {
      async: false
    });

    if (fhirPathResult.length > 0) {
      const singleResult = fhirPathResult[0];
      if (
        typeof singleResult === 'object' &&
        singleResult.linkId &&
        typeof singleResult.linkId === 'string'
      ) {
        return singleResult.linkId;
      }
    }
  } catch (e) {
    console.warn(e.message, `Target Constraint Location: ${location}}`);
  }

  return null;
}

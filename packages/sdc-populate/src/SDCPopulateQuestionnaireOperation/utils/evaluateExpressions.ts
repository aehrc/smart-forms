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

import fhirpath from 'fhirpath';
// Need to specifically import from 'index.js' to get it working with ts
import fhirpath_r4_model from 'fhirpath/fhir-context/r4/index.js';
import type { InitialExpression, ItemPopulationContext } from '../interfaces/expressions.interface';
import type { OperationOutcomeIssue } from 'fhir/r4';
import { createInvalidWarningIssue } from './operationOutcome';
import type { FetchTerminologyRequestConfig, FetchResourceRequestConfig } from '../interfaces';
import { handleFhirPathResult } from './createFhirPathContext';
import { TERMINOLOGY_SERVER_URL } from '../../globals';
import type { QuestionnaireScopes } from './itemScopes';
import { getItemScope } from './itemScopes';

/**
 * Use FHIRPath.js to evaluate initialExpressions and generate its values to be populated into the questionnaireResponse.
 * Populates values for each linkId. Each expression is evaluated in the scope of its item.
 *
 * @author Sean Fong
 */
export async function generateExpressionValues(
  initialExpressions: Record<string, InitialExpression>,
  scopes: QuestionnaireScopes,
  issues: OperationOutcomeIssue[],
  fetchTerminologyRequestConfig?: FetchTerminologyRequestConfig,
  fetchResourceRequestConfig?: FetchResourceRequestConfig
): Promise<Record<string, InitialExpression>> {
  const terminologyServerUrl = fetchTerminologyRequestConfig?.terminologyServerUrl ?? null;
  const fhirServerUrl = fetchResourceRequestConfig?.sourceServerUrl ?? null;

  for (const linkId in initialExpressions) {
    const initialExpression = initialExpressions[linkId];
    if (initialExpression) {
      const expression = initialExpression.expression;
      const { context } = getItemScope(scopes, linkId);

      // Evaluate expression by LaunchPatient or PrePopQuery
      try {
        const fhirPathResult = fhirpath.evaluate({}, expression, context, fhirpath_r4_model, {
          async: true,
          terminologyUrl: terminologyServerUrl ?? TERMINOLOGY_SERVER_URL,
          ...(fhirServerUrl && { fhirServerUrl })
        });

        initialExpression.value = await handleFhirPathResult(fhirPathResult);
      } catch (e) {
        // e is not thrown as an Error type in fhirpath.js, so we can't use `if (e instanceof Error)` here
        console.warn(
          `SDC-Populate Error: fhirpath evaluation for InitialExpression ${expression} failed. Details below:` +
            e
        );
        issues.push(createInvalidWarningIssue(String(e)));
        continue;
      }

      initialExpressions[linkId] = initialExpression;
    }
  }

  return initialExpressions;
}

/**
 * Use FHIRPath.js to evaluate an itemPopulationContext. Returns undefined if the evaluation fails.
 *
 * @author Sean Fong
 */
export async function evaluateItemPopulationContext(
  itemPopulationContext: ItemPopulationContext,
  contextMap: Record<string, any>,
  issues: OperationOutcomeIssue[],
  fetchTerminologyRequestConfig?: FetchTerminologyRequestConfig,
  fetchResourceRequestConfig?: FetchResourceRequestConfig
): Promise<any[] | undefined> {
  const terminologyServerUrl = fetchTerminologyRequestConfig?.terminologyServerUrl ?? null;
  const fhirServerUrl = fetchResourceRequestConfig?.sourceServerUrl ?? null;
  const expression = itemPopulationContext.expression;

  try {
    const fhirPathResult = fhirpath.evaluate({}, expression, contextMap, fhirpath_r4_model, {
      async: true,
      terminologyUrl: terminologyServerUrl ?? TERMINOLOGY_SERVER_URL,
      ...(fhirServerUrl && { fhirServerUrl })
    });
    return await handleFhirPathResult(fhirPathResult);
  } catch (e) {
    // e is not thrown as an Error type in fhirpath.js, so we can't use `if (e instanceof Error)` here
    console.warn(
      `SDC-Populate Error: fhirpath evaluation for ItemPopulationContext ${expression} failed. Details below:` +
        e
    );
    issues.push(createInvalidWarningIssue(String(e)));
    return undefined;
  }
}

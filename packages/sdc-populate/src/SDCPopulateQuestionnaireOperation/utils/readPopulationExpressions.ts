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

import type {
  Expression,
  Extension,
  OperationOutcomeIssue,
  Questionnaire,
  QuestionnaireItem
} from 'fhir/r4';
import type { PopulationExpressions } from '../interfaces/expressions.interface';
import { createNotSupportedWarningIssue } from './operationOutcome';

const INITIAL_EXPRESSION_URL =
  'http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-initialExpression';
const ITEM_POPULATION_CONTEXT_URL =
  'http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-itemPopulationContext';

/**
 * Recursively read the items within a questionnaire item and store their initial expressions in a <string, InitialExpression> key-value map
 *
 * @author Sean Fong
 */
export function readPopulationExpressions(
  questionnaire: Questionnaire,
  issues: OperationOutcomeIssue[] = []
): PopulationExpressions {
  const populationExpressions = {
    initialExpressions: {},
    itemPopulationContexts: {}
  };

  if (!questionnaire.item) return populationExpressions;

  questionnaire.item.forEach((item) => {
    readQuestionnaireItemRecursive(item, populationExpressions, issues, false, []);
  });
  return populationExpressions;
}

/**
 * An itemPopulationContext that was skipped because it is not in FHIRPath.
 * Its variable is never set, so initialExpressions that use it cannot be evaluated.
 */
interface SkippedItemPopulationContext {
  name: string;
  linkId: string;
}

/**
 * Recursively read a single questionnaire item/group and save its initialExpression into the object if present.
 * initialExpressions belonging to children of an itemPopulationContext group are excluded from the global map —
 * they are evaluated per-item in constructRepeatGroupInstances and must not be pre-evaluated against the full collection.
 *
 * @param skippedContexts - itemPopulationContexts of ancestor groups that were skipped because they are not in
 * FHIRPath. initialExpressions that use one of their variables are excluded and reported.
 *
 * @author Sean Fong
 */
function readQuestionnaireItemRecursive(
  item: QuestionnaireItem,
  populationExpressions: PopulationExpressions,
  issues: OperationOutcomeIssue[],
  underItemPopulationContext: boolean,
  skippedContexts: SkippedItemPopulationContext[]
): PopulationExpressions {
  reportUnsupportedPopulationExpressions(item, issues);

  const items = item.item;
  if (items && items.length > 0) {
    // Read item population context of group item
    const itemPopulationContext = getItemPopulationContext(item);
    if (itemPopulationContext && itemPopulationContext.expression && itemPopulationContext.name) {
      populationExpressions.itemPopulationContexts[itemPopulationContext.name] = {
        linkId: item.linkId,
        name: itemPopulationContext.name,
        expression: itemPopulationContext.expression,
        value: undefined
      };
    }

    // Read initial expression of group item — skipped when under an itemPopulationContext
    if (!underItemPopulationContext) {
      readInitialExpression(item, populationExpressions, issues, skippedContexts);
    }

    // A skipped itemPopulationContext (not FHIRPath) never sets its variable.
    const unsupportedItemPopulationContext = getUnsupportedItemPopulationContext(item);

    // Children of a *repeating* itemPopulationContext group are evaluated per-item in
    // constructRepeatGroupInstances, so they must be excluded from the global map.
    // Non-repeating groups (repeats: false) with itemPopulationContext are single-instance;
    // their children are evaluated globally once the context variable is available.
    // A repeating group whose itemPopulationContext was skipped creates no instances, so its children are
    // excluded too.
    const childrenUnderContext =
      underItemPopulationContext ||
      ((!!itemPopulationContext || !!unsupportedItemPopulationContext) && !!item.repeats);

    // Children of a non-repeating group whose itemPopulationContext was skipped are still evaluated, unless their
    // initialExpression uses the skipped context's variable.
    const childSkippedContexts =
      unsupportedItemPopulationContext?.name && !item.repeats
        ? [...skippedContexts, { name: unsupportedItemPopulationContext.name, linkId: item.linkId }]
        : skippedContexts;

    items.forEach((item) => {
      readQuestionnaireItemRecursive(
        item,
        populationExpressions,
        issues,
        childrenUnderContext,
        childSkippedContexts
      );
    });

    return populationExpressions;
  }

  // Read initial expression of qItem — skipped when under an itemPopulationContext
  if (!underItemPopulationContext) {
    readInitialExpression(item, populationExpressions, issues, skippedContexts);
  }

  return populationExpressions;
}

/**
 * Save the initialExpression of an item into the global map, unless it uses the variable of a skipped
 * itemPopulationContext. In that case, report a "not-supported" warning instead.
 * An initialExpression that uses a skipped variable indirectly (e.g. through another variable) is still saved, and
 * fails when evaluated.
 */
function readInitialExpression(
  item: QuestionnaireItem,
  populationExpressions: PopulationExpressions,
  issues: OperationOutcomeIssue[],
  skippedContexts: SkippedItemPopulationContext[]
) {
  const initialExpression = getInitialExpression(item);
  if (!initialExpression || !initialExpression.expression) {
    return;
  }

  const skippedContext = skippedContexts.find((context) =>
    expressionUsesVariable(initialExpression.expression ?? '', context.name)
  );
  if (skippedContext) {
    issues.push(
      createNotSupportedWarningIssue(
        `The initialExpression of item ${item.linkId} uses %${skippedContext.name}, the itemPopulationContext of item ${skippedContext.linkId}, which was not evaluated, so it was not evaluated either.`
      )
    );
    return;
  }

  populationExpressions.initialExpressions[item.linkId] = {
    expression: initialExpression.expression,
    value: undefined
  };
}

/**
 * Check if a FHIRPath expression uses an environment variable, written as %name or %`name`.
 */
export function expressionUsesVariable(expression: string, variableName: string): boolean {
  const escapedName = variableName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const variablePattern = new RegExp(`%(${escapedName}(?![A-Za-z0-9_])|\`${escapedName}\`)`);
  return variablePattern.test(expression);
}

/**
 * Add a "not-supported" warning for each initialExpression or itemPopulationContext of an item that is not in
 * FHIRPath. Population only evaluates FHIRPath, so these expressions are skipped.
 */
function reportUnsupportedPopulationExpressions(
  item: QuestionnaireItem,
  issues: OperationOutcomeIssue[]
) {
  for (const extension of item.extension ?? []) {
    let extensionName: string;
    if (extension.url === INITIAL_EXPRESSION_URL) {
      extensionName = 'initialExpression';
    } else if (extension.url === ITEM_POPULATION_CONTEXT_URL) {
      extensionName = 'itemPopulationContext';
    } else {
      continue;
    }

    const valueExpression = extension.valueExpression;
    if (!valueExpression || isFhirPathExpression(valueExpression)) {
      continue;
    }

    const languageText = valueExpression.language
      ? `is in ${valueExpression.language}, which is not supported`
      : 'has no language';
    issues.push(
      createNotSupportedWarningIssue(
        `The ${extensionName} of item ${item.linkId} ${languageText}, so it was not evaluated.`
      )
    );
  }
}

function isFhirPathExpression(expression: Expression): boolean {
  return expression.language === 'text/fhirpath';
}

/**
 * Returns the itemPopulationContext of a questionnaireItem if it is NOT in FHIRPath, i.e. if it is skipped.
 */
function getUnsupportedItemPopulationContext(item: QuestionnaireItem): Expression | null {
  const valueExpression = item.extension?.find(
    (extension: Extension) => extension.url === ITEM_POPULATION_CONTEXT_URL
  )?.valueExpression;

  return valueExpression && !isFhirPathExpression(valueExpression) ? valueExpression : null;
}

/**
 * Returns the initialExpression of a questionnaireItem if it is in FHIRPath.
 * Expressions in other languages (e.g. CQL, x-fhir-query) are not supported and return null.
 *
 * @author Sean Fong
 */
export function getInitialExpression(qItem: QuestionnaireItem): Expression | null {
  const valueExpression = qItem.extension?.find(
    (extension: Extension) => extension.url === INITIAL_EXPRESSION_URL
  )?.valueExpression;

  return valueExpression && isFhirPathExpression(valueExpression) ? valueExpression : null;
}

/**
 * Returns the itemPopulationContext of a questionnaireItem if it is in FHIRPath.
 * Expressions in other languages (e.g. CQL, x-fhir-query) are not supported and return null.
 *
 * @author Sean Fong
 */
export function getItemPopulationContext(qItem: QuestionnaireItem): Expression | null {
  const valueExpression = qItem.extension?.find(
    (extension: Extension) => extension.url === ITEM_POPULATION_CONTEXT_URL
  )?.valueExpression;

  return valueExpression && isFhirPathExpression(valueExpression) ? valueExpression : null;
}

export function getItemPopulationContextName(itemPopulationContextExpression: string): string {
  return itemPopulationContextExpression.substring(
    itemPopulationContextExpression.indexOf('%') + 1,
    itemPopulationContextExpression.indexOf('.')
  );
}

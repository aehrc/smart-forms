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

import type { OperationOutcomeIssue, Questionnaire, QuestionnaireItem } from 'fhir/r4';
import type { FetchResourceRequestConfig, FetchTerminologyRequestConfig } from '../interfaces';
import type { ItemPopulationContext } from '../interfaces/expressions.interface';
import type { ItemQueryResults } from './createFhirPathContext';
import { evaluateFhirPathVariables, getFhirPathVariables } from './createFhirPathContext';
import { evaluateItemPopulationContext } from './evaluateExpressions';

/**
 * The names an item's expressions can read. SDC makes a name visible on the item that declares it and on that
 * item's descendants. A descendant can declare the name again, which hides the outer value.
 * See https://hl7.org/fhir/uv/sdc/STU4/expressions.html#variable
 */
export interface ItemScope {
  /** Every visible name and its value. Passed to fhirpath.js as the environment variables. */
  context: Record<string, any>;

  /** The visible itemPopulationContext names, each with the linkId of the item that declares it. */
  populationContextLinkIds: Record<string, string | undefined>;
}

export interface QuestionnaireScopes {
  root: ItemScope;
  byLinkId: Map<string, ItemScope>;
  itemQueryResults: ItemQueryResults;

  /** Each value declared on an item, in document order. */
  itemDeclarations: { name: string; value: any }[];
}

/**
 * Creates the scope of every item, and evaluates the FHIRPath variables and itemPopulationContexts that items declare.
 * Items are visited in document order, parents before children, so a declaration can read its ancestors' names.
 * The value of each itemPopulationContext is also saved into itemPopulationContexts.
 *
 * @param rootContext - Names visible to the whole form: launch contexts, source queries and root variables
 * @param itemPopulationContexts - itemPopulationContexts keyed by the linkId of the item that declares them
 * @param itemQueryResults - Results of the x-fhir-query variables that items declare
 */
export async function createQuestionnaireScopes(
  questionnaire: Questionnaire,
  rootContext: Record<string, any>,
  itemPopulationContexts: Record<string, ItemPopulationContext>,
  itemQueryResults: ItemQueryResults,
  issues: OperationOutcomeIssue[],
  fetchTerminologyRequestConfig?: FetchTerminologyRequestConfig,
  fetchResourceRequestConfig?: FetchResourceRequestConfig
): Promise<QuestionnaireScopes> {
  const scopes: QuestionnaireScopes = {
    root: { context: rootContext, populationContextLinkIds: {} },
    byLinkId: new Map(),
    itemQueryResults,
    itemDeclarations: []
  };

  async function visitItem(item: QuestionnaireItem, parentScope: ItemScope) {
    const variables = await evaluateItemVariables(
      item,
      parentScope.context,
      itemQueryResults,
      issues,
      fetchTerminologyRequestConfig,
      fetchResourceRequestConfig
    );

    const itemPopulationContext = itemPopulationContexts[item.linkId];
    let scope = parentScope;
    if (variables.declaredNames.length > 0 || itemPopulationContext) {
      scope = {
        context: variables.context,
        populationContextLinkIds: { ...parentScope.populationContextLinkIds }
      };

      for (const name of variables.declaredNames) {
        // A variable hides an outer itemPopulationContext of the same name
        scope.populationContextLinkIds[name] = undefined;
        if (name in scope.context) {
          scopes.itemDeclarations.push({ name, value: scope.context[name] });
        }
      }

      if (itemPopulationContext) {
        const { name } = itemPopulationContext;
        const context = { ...scope.context };
        itemPopulationContext.value = await evaluateItemPopulationContext(
          itemPopulationContext,
          context,
          issues,
          fetchTerminologyRequestConfig,
          fetchResourceRequestConfig
        );
        bindDeclaredName(context, name, itemPopulationContext.value);
        scope.context = context;
        scope.populationContextLinkIds[name] = item.linkId;
        if (name in context) {
          scopes.itemDeclarations.push({ name, value: context[name] });
        }
      }
    }

    scopes.byLinkId.set(item.linkId, scope);

    for (const childItem of item.item ?? []) {
      await visitItem(childItem, scope);
    }
  }

  for (const item of questionnaire.item ?? []) {
    await visitItem(item, scopes.root);
  }

  return scopes;
}

/**
 * Evaluates the variables an item declares, on top of the names visible to its parent.
 * Returns the parent's context itself if the item declares none.
 */
export async function evaluateItemVariables(
  item: QuestionnaireItem,
  parentContext: Record<string, any>,
  itemQueryResults: ItemQueryResults,
  issues: OperationOutcomeIssue[],
  fetchTerminologyRequestConfig?: FetchTerminologyRequestConfig,
  fetchResourceRequestConfig?: FetchResourceRequestConfig
): Promise<{ context: Record<string, any>; declaredNames: string[] }> {
  const queryResults = Object.entries(itemQueryResults.get(item.linkId) ?? {});
  const fhirPathVariables = getFhirPathVariables(item.extension ?? []);
  if (queryResults.length === 0 && fhirPathVariables.length === 0) {
    return { context: parentContext, declaredNames: [] };
  }

  const context = { ...parentContext };
  const declaredNames = new Set<string>();

  for (const [name, resource] of queryResults) {
    bindDeclaredName(context, name, resource);
    declaredNames.add(name);
  }

  for (const variable of fhirPathVariables) {
    const evaluated = await evaluateFhirPathVariables(
      [variable],
      context,
      issues,
      fetchTerminologyRequestConfig,
      fetchResourceRequestConfig
    );

    if (variable.name) {
      if (!evaluated) {
        bindDeclaredName(context, variable.name, undefined);
      }
      declaredNames.add(variable.name);
    }
  }

  return { context, declaredNames: [...declaredNames] };
}

/**
 * Sets a declared name to its value. If there is no value because evaluation or fetching failed, an outer value of the
 * same name is replaced with an empty collection, so that it is not silently read in place of the failed one.
 * If there is no outer value, the name stays undefined and expressions that read it report an error.
 */
function bindDeclaredName(context: Record<string, any>, name: string, value: any) {
  if (value !== undefined) {
    context[name] = value;
  } else if (name in context) {
    context[name] = [];
  }
}

export function getItemScope(scopes: QuestionnaireScopes, linkId: string): ItemScope {
  return scopes.byLinkId.get(linkId) ?? scopes.root;
}

/**
 * Creates the flat context returned from population, which has one value per name.
 * It holds every root name, plus each name declared on items that has a single value across the form. The renderer
 * needs the latter because it does not run x-fhir-query variables itself. An item name is left out if a root name
 * hides it here, or if items give it different values, because no single value would be right for the whole form.
 */
export function createPopulatedContext(scopes: QuestionnaireScopes): Record<string, any> {
  const valuesByName = new Map<string, any[]>();
  for (const { name, value } of scopes.itemDeclarations) {
    if (!(name in scopes.root.context)) {
      valuesByName.set(name, [...(valuesByName.get(name) ?? []), value]);
    }
  }

  const populatedContext = { ...scopes.root.context };
  for (const [name, [firstValue, ...otherValues]] of valuesByName) {
    if (
      otherValues.length === 0 ||
      otherValues.every((value) => JSON.stringify(value) === JSON.stringify(firstValue))
    ) {
      populatedContext[name] = firstValue;
    }
  }

  return populatedContext;
}

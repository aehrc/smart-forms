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
  InputParameters,
  ReferenceContext,
  ResourceContext
} from '../interfaces/inputParameters.interface';
import { isContextParameter } from './typePredicates';
import fhirpath from 'fhirpath';
// Need to specifically import from 'index.js' to get it working with ts
import fhirpath_r4_model from 'fhirpath/fhir-context/r4/index.js';
import type {
  Bundle,
  Expression,
  Extension,
  FhirResource,
  OperationOutcomeIssue,
  Questionnaire,
  QuestionnaireItem
} from 'fhir/r4';
import type {
  FetchResourceCallback,
  FetchResourceRequestConfig,
  FetchTerminologyRequestConfig
} from '../interfaces';
import { createInvalidWarningIssue, createNotFoundWarningIssue } from './operationOutcome';
import { TERMINOLOGY_SERVER_URL } from '../../globals';
import { emptyResponse } from './emptyResource';
import { createReferenceContextTuple, createResourceContextTuple } from './createContextTuples';

/**
 * Results of the x-fhir-query variables declared on items: linkId -> variable name -> fetched resource.
 * A result is undefined if it could not be fetched.
 */
export type ItemQueryResults = Map<string, Record<string, FhirResource | undefined>>;

/**
 * Creates the root FHIRPath evaluation context for questionnaire population operations.
 * This context includes launch contexts, resolved FHIR resources, and evaluated questionnaire-level variables that can
 * be referenced in FHIRPath expressions throughout the questionnaire. It handles both direct resource contexts and
 * reference-based contexts that need to be fetched from external FHIR servers during the population process.
 * Names declared on items are not part of it, see createQuestionnaireScopes().
 *
 * @param itemQueryResults - Filled with the results of x-fhir-query variables declared on items. They are only visible
 * to the item that declares them and its descendants.
 */
export async function createFhirPathContext(
  parameters: InputParameters,
  questionnaire: Questionnaire,
  fetchResourceCallback: FetchResourceCallback,
  fetchResourceRequestConfig: FetchResourceRequestConfig,
  issues: OperationOutcomeIssue[],
  fetchTerminologyRequestConfig?: FetchTerminologyRequestConfig,
  itemQueryResults: ItemQueryResults = new Map()
): Promise<Record<string, any>> {
  const { linkIdsByContext, alsoOnRoot, duplicates } = matchItemQueryVariables(
    questionnaire,
    getReferenceContexts(parameters)
  );

  const { launchContexts, updatedReferenceContexts, updatedContainedBatchContexts } =
    await replaceFhirPathEmbeddings(
      parameters,
      questionnaire,
      fetchTerminologyRequestConfig,
      fetchResourceRequestConfig
    );

  const fhirPathContext: Record<string, any> = {
    resource: structuredClone(emptyResponse),
    rootResource: structuredClone(emptyResponse)
  };

  // Add launch contexts and contained batch contexts to contextMap
  for (const launchContext of launchContexts) {
    fhirPathContext[launchContext.part[0].valueString] = launchContext.part[1].resource;
  }

  for (const containedBatchContext of updatedContainedBatchContexts) {
    fhirPathContext[containedBatchContext.part[0].valueString] =
      containedBatchContext.part[1].resource;
  }

  // A query declared on items is saved for those items. It is only saved for the whole form if the root declares it too.
  const contextMapsByContext = new Map<ReferenceContext, Record<string, any>[]>();
  for (const [referenceContext, linkIds] of linkIdsByContext) {
    const name = referenceContext.part[0].valueString;
    const contextMaps: Record<string, any>[] = linkIds.map((linkId) => {
      const itemResults = itemQueryResults.get(linkId) ?? {};
      itemResults[name] = undefined;
      itemQueryResults.set(linkId, itemResults);
      return itemResults;
    });
    if (alsoOnRoot.has(referenceContext)) {
      contextMaps.push(fhirPathContext);
    }
    contextMapsByContext.set(referenceContext, contextMaps);
  }

  // Resolve and populate reference context resources into contextMap
  await populateReferenceContextsIntoContextMap(
    updatedReferenceContexts.filter((referenceContext) => !duplicates.has(referenceContext)),
    fhirPathContext,
    fetchResourceCallback,
    fetchResourceRequestConfig,
    issues,
    contextMapsByContext
  );

  // Resolve and populate contained batch resources into contextMap
  await populateBatchContextsIntoContextMap(
    updatedContainedBatchContexts,
    fhirPathContext,
    fetchResourceCallback,
    fetchResourceRequestConfig,
    issues
  );

  // Evaluate questionnaire-level FHIRPath variables
  await evaluateFhirPathVariables(
    getFhirPathVariables(questionnaire.extension ?? []),
    fhirPathContext,
    issues,
    fetchTerminologyRequestConfig,
    fetchResourceRequestConfig
  );

  return fhirPathContext;
}

/**
 * Finds the reference contexts that are the x-fhir-query variables of items, by matching their name and query.
 * Must be called before FHIRPath embeddings are replaced, because replacing them changes the queries.
 * A name and query supplied more than once maps to the first reference context only, so it is fetched once.
 */
export function matchItemQueryVariables(
  questionnaire: Questionnaire,
  referenceContexts: ReferenceContext[]
): {
  linkIdsByContext: Map<ReferenceContext, string[]>;
  alsoOnRoot: Set<ReferenceContext>;
  duplicates: Set<ReferenceContext>;
} {
  const linkIdsByQuery = new Map<string, string[]>();
  const getKey = (name?: string, query?: string) => JSON.stringify([name, query]);

  function visitItem(item: QuestionnaireItem) {
    for (const variable of getVariables(item.extension ?? [], 'application/x-fhir-query')) {
      const key = getKey(variable.name, variable.expression);
      linkIdsByQuery.set(key, [...(linkIdsByQuery.get(key) ?? []), item.linkId]);
    }
    item.item?.forEach(visitItem);
  }
  questionnaire.item?.forEach(visitItem);

  const rootKeys = new Set(
    getVariables(questionnaire.extension ?? [], 'application/x-fhir-query').map((variable) =>
      getKey(variable.name, variable.expression)
    )
  );

  const linkIdsByContext = new Map<ReferenceContext, string[]>();
  const alsoOnRoot = new Set<ReferenceContext>();
  const duplicates = new Set<ReferenceContext>();
  const matchedKeys = new Set<string>();
  for (const referenceContext of referenceContexts) {
    const key = getKey(
      referenceContext.part[0].valueString,
      referenceContext.part[1].valueReference.reference
    );
    const linkIds = linkIdsByQuery.get(key);
    if (!linkIds) {
      continue;
    }

    if (matchedKeys.has(key)) {
      duplicates.add(referenceContext);
      continue;
    }

    matchedKeys.add(key);
    linkIdsByContext.set(referenceContext, linkIds);
    if (rootKeys.has(key)) {
      alsoOnRoot.add(referenceContext);
    }
  }

  return { linkIdsByContext, alsoOnRoot, duplicates };
}

/**
 * Evaluates an array of FHIRPath variable expressions and adds their results to the FHIRPath context.
 * Each variable's expression is evaluated against the current context and the result is stored
 * using the variable's name, making it available for reference in other FHIRPath expressions
 * in the scope of that context using %variableName syntax.
 *
 * @returns true if every variable was evaluated without an error
 */
export async function evaluateFhirPathVariables(
  variables: Expression[],
  fhirPathContext: Record<string, any>,
  issues: OperationOutcomeIssue[],
  fetchTerminologyRequestConfig?: FetchTerminologyRequestConfig,
  fetchResourceRequestConfig?: FetchResourceRequestConfig
): Promise<boolean> {
  if (variables.length === 0) {
    return true;
  }

  let allEvaluated = true;

  const terminologyServerUrl = fetchTerminologyRequestConfig?.terminologyServerUrl ?? null;
  const fhirServerUrl = fetchResourceRequestConfig?.sourceServerUrl ?? null;

  for (const variable of variables) {
    if (variable.expression) {
      try {
        const fhirPathResult = fhirpath.evaluate(
          {},
          variable.expression,
          fhirPathContext,
          fhirpath_r4_model,
          {
            async: true,
            terminologyUrl: terminologyServerUrl ?? TERMINOLOGY_SERVER_URL,
            ...(fhirServerUrl && { fhirServerUrl })
          }
        );

        fhirPathContext[`${variable.name}`] = await handleFhirPathResult(fhirPathResult);
      } catch (e) {
        // e is not thrown as an Error type in fhirpath.js, so we can't use `if (e instanceof Error)` here
        console.warn(
          `SDC-Populate Error: fhirpath evaluation for FHIRPath variable ${variable.expression} failed. Details below:` +
            e
        );
        issues.push(createInvalidWarningIssue(String(e)));
        allEvaluated = false;
      }
    }
  }

  return allEvaluated;
}

/**
 * Get fhirpath variables from an array of extensions
 */
export function getFhirPathVariables(extensions: Extension[]): Expression[] {
  return getVariables(extensions, 'text/fhirpath');
}

function getVariables(
  extensions: Extension[],
  language: 'text/fhirpath' | 'application/x-fhir-query'
): Expression[] {
  return (
    extensions
      .filter(
        (extension) =>
          extension.url === 'http://hl7.org/fhir/StructureDefinition/variable' &&
          extension.valueExpression?.language === language
      )
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      .map((extension) => extension.valueExpression!)
  );
}

/**
 * Resolves reference-based context parameters by fetching the actual FHIR resources they point to.
 * Reference contexts contain URLs or references to FHIR resources that need to be retrieved from
 * external servers before they can be used in FHIRPath expressions. This function handles the
 * asynchronous fetching process and populates the context map with the resolved resources.
 *
 * @param contextMapsByContext - Reference contexts to save into other context maps instead of contextMap
 */
export async function populateReferenceContextsIntoContextMap(
  referenceContexts: ReferenceContext[],
  contextMap: Record<string, any>,
  fetchResourceCallback: FetchResourceCallback,
  fetchResourceRequestConfig: FetchResourceRequestConfig,
  issues: OperationOutcomeIssue[],
  contextMapsByContext?: Map<ReferenceContext, Record<string, any>[]>
) {
  // Get promises from context references
  let referenceContextTuples = referenceContexts.map((referenceContext) =>
    createReferenceContextTuple(referenceContext, fetchResourceCallback, fetchResourceRequestConfig)
  );

  try {
    // Resolve promises for referenceContextsTuple
    const promises: Promise<any>[] = referenceContextTuples.map(([, promise]) => promise);
    const settledPromises = await Promise.allSettled(promises);
    const resources: (FhirResource | null)[] = settledPromises.map((settledPromise) => {
      if (settledPromise.status === 'rejected') {
        return null;
      }

      let resource: FhirResource | null = null;

      // Get lookupResult from response (fhirClient and fetch scenario)
      if (responseDataIsFhirResource(settledPromise.value)) {
        resource = settledPromise.value;
      }
      // Fallback to get valueSet from response.data (axios scenario)
      if (
        !resource &&
        settledPromise.value.data &&
        responseDataIsFhirResource(settledPromise.value.data)
      ) {
        resource = settledPromise.value.data;
      }

      return resource;
    });

    // Update referenceContextTuples with resolved resources
    referenceContextTuples = referenceContextTuples.map((tuple, i) => {
      const [referenceContext, promise] = tuple;
      return [referenceContext, promise, resources[i] ?? null];
    });
  } catch (e) {
    if (e instanceof Error) {
      issues.push(createInvalidWarningIssue(e.message));
    }
  }

  // Add resources to contextMap
  for (let i = 0; i < referenceContextTuples.length; i++) {
    const referenceContextTuple = referenceContextTuples[i];
    if (!referenceContextTuple) {
      continue;
    }

    const referenceContext = referenceContextTuple[0];
    const resource = referenceContextTuple[2];
    if (!resource) {
      issues.push(
        createNotFoundWarningIssue(
          `The reference ${referenceContext.part[1]?.valueReference.reference} from context ${referenceContext.part[0]?.valueString} cannot be resolved`
        )
      );
      continue;
    }

    // If resource is an OperationOutcome, add to issues array
    if (resource.resourceType === 'OperationOutcome') {
      issues.push(...resource.issue);
      continue;
    }

    // Add resource to contextMap
    const contextName = referenceContext.part[0].valueString;
    if (contextName) {
      for (const targetMap of contextMapsByContext?.get(referenceContext) ?? [contextMap]) {
        targetMap[contextName] = resource;
      }
    }
  }
}

/**
 * Processes batch context bundles by fetching the individual resources referenced in batch entries.
 * Batch contexts contain FHIR Bundle resources with batch-type entries that specify multiple resources
 * to be fetched. This function executes the batch requests and populates each bundle entry with
 * the corresponding fetched resource data for use in FHIRPath expressions.
 */
export async function populateBatchContextsIntoContextMap(
  batchContexts: ResourceContext[],
  contextMap: Record<string, any>,
  fetchResourceCallback: FetchResourceCallback,
  fetchResourceRequestConfig: FetchResourceRequestConfig,
  issues: OperationOutcomeIssue[]
) {
  // Get promises from contained batch contexts
  const batchContextTuples: [ResourceContext, Promise<any>, FhirResource | null][][] = [];
  for (const batchContext of batchContexts) {
    const batchBundle = batchContext.part[1].resource as Bundle;
    // batch bundle empty
    if (!batchBundle.entry || batchBundle.entry.length === 0) {
      batchContextTuples.push([]);
      continue;
    }

    // batch bundle contains entries, create a request for each entry
    const batchContextEntryTuples = batchBundle.entry.map((entry) =>
      createResourceContextTuple(
        batchContext,
        entry,
        fetchResourceCallback,
        fetchResourceRequestConfig
      )
    );

    batchContextTuples.push(batchContextEntryTuples);
  }

  // Resolve promises for batchContextsTuples and add populated batch bundles to contextMap
  try {
    for (const batchContextEntryTuples of batchContextTuples) {
      if (!batchContextEntryTuples[0]) {
        continue;
      }

      // Ensure batch bundle is available
      const resourceContext = batchContextEntryTuples[0][0];
      const batchBundleName = resourceContext.part[0].valueString;
      const batchBundle = resourceContext.part[1].resource as Bundle;
      if (!batchBundle.entry || batchBundle.entry.length === 0) {
        continue;
      }

      // Resolve promises for batchContextEntryTuples
      const promises: Promise<any>[] = batchContextEntryTuples.map(([, promise]) => promise);
      const settledPromises = await Promise.allSettled(promises);
      const resources: (FhirResource | null)[] = settledPromises.map((settledPromise) => {
        if (settledPromise.status === 'rejected') {
          return null;
        }

        const response = settledPromise.value;
        if (responseDataIsFhirResource(response?.data)) {
          return response.data as FhirResource;
        }

        return null;
      });

      // Add resources to batch bundle
      for (let i = 0; i < resources.length; i++) {
        const resource = resources[i];
        const entry = batchBundle.entry[i];

        // If resource or entry is null, add a warning issue
        if (!resource || !entry) {
          issues.push(
            createNotFoundWarningIssue(
              `The resource for ${batchBundleName} entry ${i} could not be resolved.`
            )
          );
          continue;
        }

        // If resource is an OperationOutcome, add issues to issues array
        if (resource.resourceType === 'OperationOutcome') {
          issues.push(...resource.issue);
          continue;
        }

        // Add resource to batch bundle entry
        entry.resource = resource;
      }

      // Add batch bundle to contextMap
      contextMap[batchBundleName] = batchBundle;
    }
  } catch (e) {
    if (e instanceof Error) {
      issues.push(createInvalidWarningIssue(e.message));
    }
  }
}

/**
 * Type guard function to determine if response data represents a valid FHIR resource.
 * This function checks for the presence and type of the resourceType property which is
 * required for all FHIR resources. It's used to validate responses from FHIR servers
 * before attempting to process them as FHIR resources in the population context.
 */
export function responseDataIsFhirResource(responseData: any): responseData is FhirResource {
  return !!(
    responseData &&
    responseData.resourceType &&
    typeof responseData.resourceType === 'string'
  );
}

function getReferenceContexts(parameters: InputParameters): ReferenceContext[] {
  return parameters.parameter.filter(
    (param) => isContextParameter(param) && param.part && !!param.part[1].valueReference?.reference
  ) as ReferenceContext[];
}

/**
 * Processes and evaluates FHIRPath embeddings found in context references and batch contexts.
 * FHIRPath embeddings use {{%expression}} syntax within URLs and references to create dynamic
 * values based on launch context data. This function identifies these embeddings, evaluates them
 * against available launch contexts, and replaces them with their computed values.
 */
export async function replaceFhirPathEmbeddings(
  parameters: InputParameters,
  questionnaire: Questionnaire,
  fetchTerminologyRequestConfig?: FetchTerminologyRequestConfig,
  fetchResourceRequestConfig?: FetchResourceRequestConfig
): Promise<{
  launchContexts: ResourceContext[];
  updatedReferenceContexts: ReferenceContext[];
  updatedContainedBatchContexts: ResourceContext[];
}> {
  const launchContexts = parameters.parameter.filter(
    (param) =>
      isContextParameter(param) &&
      param.part &&
      !!param.part[1].resource &&
      param.part[1].resource?.resourceType !== 'Bundle'
  ) as ResourceContext[];

  const referenceContexts = getReferenceContexts(parameters);

  // Get and transform context references which references contained batchs into a separate array
  const containedBatchContexts: ResourceContext[] = getContainedBatchContexts(
    referenceContexts,
    questionnaire
  );

  if (launchContexts.length > 0) {
    // Get and store fhirpath embeddings from reference contexts and contained batch contexts into a map
    const fhirPathEmbeddingsMap = getFhirPathEmbeddings(referenceContexts, containedBatchContexts);

    // evaluate fhirpath embeddings with values from launch context map
    const evaluatedFhirPathEmbeddingsMap = await evaluateFhirPathEmbeddings(
      fhirPathEmbeddingsMap,
      launchContexts,
      fetchTerminologyRequestConfig,
      fetchResourceRequestConfig
    );

    // Replace fhirpath embeddings with evaluated values
    const { updatedReferenceContexts, updatedContainedBatchContexts } =
      replaceEvaluatedFhirPathEmbeddingsInContexts(
        evaluatedFhirPathEmbeddingsMap,
        referenceContexts,
        containedBatchContexts
      );

    return { launchContexts, updatedReferenceContexts, updatedContainedBatchContexts };
  } else {
    return {
      launchContexts,
      updatedReferenceContexts: referenceContexts,
      updatedContainedBatchContexts: containedBatchContexts
    };
  }
}

/**
 * Extracts contained batch Bundle resources from reference contexts that point to questionnaire.contained resources.
 * When reference contexts use '#' prefixed references, they point to resources contained within the questionnaire
 * itself rather than external resources. This function identifies these contained batch bundles and converts
 * them into resource contexts for processing during population.
 */
export function getContainedBatchContexts(
  referenceContexts: ReferenceContext[],
  questionnaire: Questionnaire
): ResourceContext[] {
  const containedBatchContexts: ResourceContext[] = [];
  const containedResources = questionnaire.contained;
  for (const referenceContext of referenceContexts) {
    const reference = referenceContext.part[1].valueReference.reference;
    if (
      reference &&
      reference.startsWith('#') &&
      containedResources &&
      containedResources.length > 0
    ) {
      const containedReference = reference.slice(1);
      const batch = containedResources.find(
        (resource) => resource.id === containedReference && resource.resourceType === 'Bundle'
      ) as Bundle | undefined;

      if (batch && batch.entry && batch.id) {
        containedBatchContexts.push({
          name: 'context',
          part: [
            {
              name: 'name',
              valueString: referenceContext.part[0].valueString
            },
            {
              name: 'content',
              resource: batch
            }
          ]
        });
      }
    }
  }

  return containedBatchContexts;
}

/**
 * Scans reference contexts and batch contexts to identify all FHIRPath embeddings that need evaluation.
 * FHIRPath embeddings use {{%expression}} syntax and are commonly found in URLs and references
 * where dynamic values from launch contexts need to be substituted. This function creates a map
 * of all unique embeddings found across all contexts for subsequent evaluation.
 */
export function getFhirPathEmbeddings(
  referenceContexts: ReferenceContext[],
  containedBatchContexts: ResourceContext[]
): Record<string, string> {
  const fhirPathEmbeddingsMap: Record<string, string> = {};

  // Identify and store fhirpath embeddings from referenceContexts and containedBatchContexts in a map
  for (const referenceContext of referenceContexts) {
    const reference = referenceContext.part[1].valueReference.reference;
    if (reference) {
      const fhirPathEmbeddings = readFhirPathEmbeddingsFromStr(reference);
      for (const embedding of fhirPathEmbeddings) {
        if (embedding) {
          fhirPathEmbeddingsMap[embedding] = '';
        }
      }
    }
  }

  for (const containedBatchContext of containedBatchContexts) {
    const batch = containedBatchContext.part[1].resource;
    if (batch.resourceType === 'Bundle' && batch.entry && batch.entry.length > 0) {
      for (const entry of batch.entry) {
        if (entry.request?.url) {
          const fhirPathEmbeddings = readFhirPathEmbeddingsFromStr(entry.request.url);
          for (const embedding of fhirPathEmbeddings) {
            if (embedding) {
              fhirPathEmbeddingsMap[embedding] = '';
            }
          }
        }
      }
    }
  }

  return fhirPathEmbeddingsMap;
}

/**
 * Evaluates FHIRPath embeddings against launch context data to produce concrete values for substitution.
 * Each embedding expression is evaluated using the appropriate launch context resource as the root,
 * allowing dynamic references like {{%patient.id}} to be resolved to actual patient IDs from
 * the launch context for use in URLs and resource references.
 */
export async function evaluateFhirPathEmbeddings(
  fhirPathEmbeddingsMap: Record<string, string>,
  launchContexts: ResourceContext[],
  fetchTerminologyRequestConfig?: FetchTerminologyRequestConfig,
  fetchResourceRequestConfig?: FetchResourceRequestConfig
) {
  const terminologyServerUrl = fetchTerminologyRequestConfig?.terminologyServerUrl ?? null;
  const fhirServerUrl = fetchResourceRequestConfig?.sourceServerUrl ?? null;

  // transform launch contexts to launch context map
  const launchContextMap: Record<string, FhirResource> = {};
  for (const launchContext of launchContexts) {
    launchContextMap[launchContext.part[0].valueString] = launchContext.part[1].resource;
  }

  // evaluate fhirpath embeddings within map
  for (const embedding of Object.keys(fhirPathEmbeddingsMap)) {
    const contextName = embedding.split('.')[0];
    const fhirPathQuery = embedding.split('.').slice(1).join('.');

    if (contextName) {
      try {
        const fhirPathResult = fhirpath.evaluate(launchContextMap[contextName], fhirPathQuery, {
          async: true,
          terminologyUrl: terminologyServerUrl ?? TERMINOLOGY_SERVER_URL,
          ...(fhirServerUrl && { fhirServerUrl })
        });
        fhirPathEmbeddingsMap[embedding] = (await handleFhirPathResult(fhirPathResult))[0];
      } catch (e) {
        console.warn('SDC-Populate Error: Evaluate fhirpath embeddings failed. Details below:' + e);
      }
    }
  }

  return fhirPathEmbeddingsMap;
}

/**
 * Replaces FHIRPath embeddings with their evaluated values throughout reference and batch contexts.
 * After embeddings have been evaluated, this function performs string replacement to substitute
 * all {{%expression}} patterns with their computed values in URLs, references, and other string
 * fields where dynamic content was specified using FHIRPath embedding syntax.
 */
export function replaceEvaluatedFhirPathEmbeddingsInContexts(
  evaluatedFhirPathEmbeddingsMap: Record<string, string>,
  referenceContexts: ReferenceContext[],
  containedBatchContexts: ResourceContext[]
): {
  updatedReferenceContexts: ReferenceContext[];
  updatedContainedBatchContexts: ResourceContext[];
} {
  const evaluatedFhirPathEmbeddingsTuple = Object.entries(evaluatedFhirPathEmbeddingsMap);

  // Replace fhirpath embeddings with evaluated values
  referenceContexts.forEach((referenceContext) => {
    evaluatedFhirPathEmbeddingsTuple.forEach(([embedding, value]) => {
      if (referenceContext.part[1].valueReference.reference) {
        referenceContext.part[1].valueReference.reference = replaceFhirPathEmbeddingInUrl(
          referenceContext.part[1].valueReference.reference,
          embedding,
          value
        );
      }
    });
  });

  // Remove reference contexts which references contained resources
  const filteredReferenceContexts = referenceContexts.filter(
    (referenceContext) =>
      referenceContext.part[1].valueReference.reference &&
      !referenceContext.part[1].valueReference.reference.startsWith('#')
  );

  containedBatchContexts.forEach((containedBatchContext) => {
    const batch = containedBatchContext.part[1].resource;
    if (batch.resourceType === 'Bundle' && batch.entry && batch.entry.length > 0) {
      for (const entry of batch.entry) {
        evaluatedFhirPathEmbeddingsTuple.forEach(([embedding, value]) => {
          if (entry.request?.url) {
            entry.request.url = replaceFhirPathEmbeddingInUrl(entry.request.url, embedding, value);
          }
        });
      }
    }
  });

  return {
    updatedReferenceContexts: filteredReferenceContexts,
    updatedContainedBatchContexts: containedBatchContexts
  };
}

/**
 * Replaces every {{%embedding}} in a URL with the embedding's evaluated value.
 * The embedding is matched as literal text, not as a regular expression, so FHIRPath such as
 * .where(...), [0], | or a ')' in a string literal matches only itself and cannot throw.
 * In the query string (after the first '?') the value is percent-encoded, so characters such as
 * &, + or # stay part of the parameter value. Before the '?', e.g. a reference used as the path,
 * the value is inserted as it is.
 */
export function replaceFhirPathEmbeddingInUrl(
  url: string,
  embedding: string,
  value: unknown
): string {
  const token = `{{%${embedding}}}`;
  if (!url.includes(token)) {
    return url;
  }

  // replace() converted a non-string value with String(); keep that behaviour
  const valueString = String(value);
  const queryStart = url.indexOf('?');
  const path = queryStart === -1 ? url : url.slice(0, queryStart);
  const query = queryStart === -1 ? '' : url.slice(queryStart);

  // split/join rather than replace(): a replacement string would expand patterns such as $&
  return (
    path.split(token).join(valueString) + query.split(token).join(encodeURIComponent(valueString))
  );
}

const FHIRPATH_EMBEDDING_REGEX = /{{%(.*?)}}/g;

/**
 * Extracts FHIRPath embedding expressions from strings using regex pattern matching.
 * FHIRPath embeddings are enclosed in {{%...}} syntax within strings and this function
 * uses a regex pattern to find all such expressions and extract just the FHIRPath expression
 * part for evaluation, enabling dynamic content substitution in URLs and references.
 */
export function readFhirPathEmbeddingsFromStr(expression: string): string[] {
  return [...expression.matchAll(FHIRPATH_EMBEDDING_REGEX)].map((match) => match[1] ?? '');
}

/**
 * Handles both synchronous and asynchronous FHIRPath evaluation results uniformly.
 * FHIRPath evaluation can return either direct results or promises depending on whether
 * async operations like terminology lookups are involved. This function provides a consistent
 * interface for handling both cases and ensuring all results are properly awaited when needed.
 */
export async function handleFhirPathResult(result: any[] | Promise<any[]>) {
  if (result instanceof Promise) {
    return await result;
  }

  return result;
}

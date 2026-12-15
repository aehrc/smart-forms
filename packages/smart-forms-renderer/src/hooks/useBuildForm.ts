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

import { useLayoutEffect, useRef, useState } from 'react';
import { deepEqual } from 'fast-equals';
import { buildForm } from '../utils';
import { waitForLatestBuild } from '../utils/manageForm';
import type { BuildFormParams } from '../utils/manageForm';

// Returns the previous value while the new one is deep-equal to it, so that an inline object
// recreated on every render does not start a new build
function useDeepEqualValue<T>(value: T): T {
  const ref = useRef(value);
  if (!deepEqual(ref.current, value)) {
    ref.current = value;
  }
  return ref.current;
}

/**
 * React hook wrapping around {@link buildForm} to build a form from a Questionnaire and an optional filled QuestionnaireResponse.
 * If a QuestionnaireResponse is not provided, an empty QuestionnaireResponse is set as the initial QuestionnaireResponse.
 *
 * The build process also supports:
 * - Applying readOnly mode to all items in the form view
 * - Providing a default terminology server URL (fallbacks to a public Ontoserver instance if not provided)
 * - Passing additional SDC variables into the FhirPathContext (e.g. for pre-population purposes)
 * - Adjusting renderer styling and behaviour via `rendererConfigStore`
 * - Overriding QuestionnaireItem rendering via `qItemOverrideComponents`
 * - Overriding SDC UI controls via `sdcUiOverrideComponents`
 *
 * @param params - {@link BuildFormParams} containing the configuration for building the form
 * @returns Hook result for form building lifecycle
 *
 * @author Sean Fong
 */
function useBuildForm(params: BuildFormParams) {
  const { questionnaire, questionnaireResponse, readOnly, terminologyServerUrl } = params;

  // Setting isBuilding re-renders the caller, which may pass these options as new but equal objects
  const additionalContext = useDeepEqualValue(params.additionalContext);
  const rendererConfigOptions = useDeepEqualValue(params.rendererConfigOptions);
  const qItemOverrideComponents = useDeepEqualValue(params.qItemOverrideComponents);
  const sdcUiOverrideComponents = useDeepEqualValue(params.sdcUiOverrideComponents);

  const [isBuilding, setIsBuilding] = useState(true);

  useLayoutEffect(() => {
    let cancelled = false;

    setIsBuilding(true);
    buildForm({
      questionnaire,
      questionnaireResponse,
      readOnly,
      terminologyServerUrl,
      additionalContext,
      rendererConfigOptions,
      qItemOverrideComponents,
      sdcUiOverrideComponents
    }).catch((e) => {
      console.error('buildForm(): Failed to build form', e);
    });

    // A newer buildForm() call, possibly made outside this hook, may replace this one before it settles:
    // follow whichever call is the latest, not this one
    waitForLatestBuild().then(() => {
      if (!cancelled) {
        setIsBuilding(false);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [
    questionnaire,
    questionnaireResponse,
    readOnly,
    terminologyServerUrl,
    additionalContext,
    rendererConfigOptions,
    qItemOverrideComponents,
    sdcUiOverrideComponents
  ]);

  return isBuilding;
}

export default useBuildForm;

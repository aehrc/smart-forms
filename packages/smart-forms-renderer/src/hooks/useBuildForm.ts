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

import { useLayoutEffect, useState } from 'react';
import { buildForm } from '../utils';
import { waitForLatestBuild } from '../utils/manageForm';
import type { BuildFormParams } from '../utils/manageForm';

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
  const {
    questionnaire,
    questionnaireResponse,
    readOnly,
    terminologyServerUrl,
    additionalContext,
    rendererConfigOptions,
    qItemOverrideComponents,
    sdcUiOverrideComponents
  } = params;

  const [isBuilding, setIsBuilding] = useState(true);

  useLayoutEffect(() => {
    let cancelled = false;

    buildForm({
      questionnaire,
      questionnaireResponse,
      readOnly,
      terminologyServerUrl,
      additionalContext,
      rendererConfigOptions,
      qItemOverrideComponents,
      sdcUiOverrideComponents
    })
      .then(async (isBuilt) => {
        // Replaced by a newer buildForm() call, possibly made outside this hook: wait for that build
        if (!isBuilt) {
          await waitForLatestBuild();
        }
        if (!cancelled) {
          setIsBuilding(false);
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setIsBuilding(false);
        }
        console.error('buildForm(): Failed to build form', e);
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

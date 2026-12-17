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

import { createStore } from 'zustand/vanilla';
import type {
  OperationOutcome,
  Questionnaire,
  QuestionnaireResponse,
  QuestionnaireResponseItem
} from 'fhir/r4';
import { emptyResponse } from '../utils/emptyResource';
import type { Diff } from 'deep-diff';
import { diff } from 'deep-diff';
import { createSelectors } from './selector';
import { validateForm } from '../utils/validate';
import { questionnaireStore } from './questionnaireStore';
import { createQuestionnaireResponseItemMap } from '../utils/questionnaireResponseStoreUtils/updatableResponseItems';
import { generateUniqueId } from '../utils/extractObservation';
import { assignRepeatIds } from '../utils/assignRepeatIds';

function hasErrors(invalidItems: Record<string, OperationOutcome>): boolean {
  return Object.values(invalidItems).some((outcome) =>
    outcome.issue.some((issue) => issue.severity === 'error' || issue.severity === 'fatal')
  );
}

/**
 * QuestionnaireResponseStore properties and methods
 * Properties can be accessed for fine-grain details.
 * Methods are usually used internally, but it is possible to use them externally to hook into the renderer for more fine-grain control.
 *
 * @property key - The React key of the questionnaireResponse, used internally for refreshing the BaseRenderer
 * @property sourceResponse - The original response created when the form is first initialised i.e. empty, pre-populated, opened saved draft. It is kept as given, without the internal ids `updatableResponse` has
 * @property updatableResponse - The current state of the response that is being updated via form fields. Every repeating group instance has an internal `item.id` and every answer of a repeating question an internal `answer.id` (see `assignRepeatIds()`), which `getResponse()` removes
 * @property updatableResponseItems - Key-value pair of updatableResponse items `Record<linkId, QR.item(s)>`
 * @property formChangesHistory - Array of form changes history in the form of deep-diff objects
 * @property invalidItems - Key-value pair of invalid items based on defined value constraints in the questionnaire `Record<errorKey, OperationOutcome>`. For items outside a repeating group the errorKey is the bare `linkId`. For items inside one or more repeating group instances it is `linkId///path`, where path is the dot-separated indices of the enclosing instances **within the QuestionnaireResponse** e.g. `myField///1`, or `myField///0.2` when nested — so each instance tracks its own errors instead of all instances sharing one key. Use `getValidationErrorKey()` / `getBaseLinkIdFromErrorKey()` from `utils/validateErrorKey` to build or parse a key rather than assuming a bare linkId
 * @property requiredItemsIsHighlighted - Required items are not highlighted by default (to provide a less-jarring UX), but can be manually toggled to be highlighted
 * @property responseIsValid - Whether there are any invalid items in the response
 * @property validateQuestionnaireResponse - Used to validate the questionnaire response based on the questionnaire
 * @property buildSourceResponse - Used to build the source response when the form is first initialised. Clears formChangesHistory
 * @property updateResponse - Used to update the current response, initialUpdate flag is to ensure formChangesHistory is not updated during the first update after form build
 * @property setUpdatableResponseAsSaved - Used to set a saved response as the current response
 * @property setUpdatableResponseAsEmpty - Used to set an empty response as the current response
 * @property destroySourceResponse - Used to destroy the source response  and reset all properties
 * @property highlightRequiredItems - Used to highlight invalid items and show error feedback in the UI
 *
 * @author Sean Fong
 */
export interface QuestionnaireResponseStoreType {
  key: string;
  sourceResponse: QuestionnaireResponse;
  updatableResponse: QuestionnaireResponse;
  updatableResponseItems: Record<string, QuestionnaireResponseItem[]>;
  formChangesHistory: (Diff<QuestionnaireResponse, QuestionnaireResponse>[] | null)[];
  invalidItems: Record<string, OperationOutcome>;
  requiredItemsIsHighlighted: boolean;
  responseIsValid: boolean;
  responseHasErrors: boolean;
  validateResponse: (questionnaire: Questionnaire, updatedResponse: QuestionnaireResponse) => void;
  buildSourceResponse: (response: QuestionnaireResponse) => void;
  updateResponse: (updatedResponse: QuestionnaireResponse, isInitialUpdate: boolean) => void;
  setUpdatableResponseAsSaved: (savedResponse: QuestionnaireResponse) => void;
  setUpdatableResponseAsEmpty: (clearedResponse: QuestionnaireResponse) => void;
  destroySourceResponse: () => void;
  highlightRequiredItems: () => void;
}

/**
 * QuestionnaireResponse state management store which contains all properties and methods to manage the state of the questionnaireResponse.
 * This is the vanilla version of the store which can be used in non-React environments.
 * @see {@link QuestionnaireResponseStoreType} for available properties and methods.
 *
 * @author Sean Fong
 */
export const questionnaireResponseStore = createStore<QuestionnaireResponseStoreType>()(
  (set, get) => ({
    key: 'QR-initial-key',
    sourceResponse: structuredClone(emptyResponse),
    updatableResponse: structuredClone(emptyResponse),
    updatableResponseItems: {},
    formChangesHistory: [],
    invalidItems: {},
    requiredItemsIsHighlighted: false,
    responseIsValid: true,
    responseHasErrors: false,
    validateResponse: (questionnaire: Questionnaire, updatedResponse: QuestionnaireResponse) => {
      const updatedInvalidItems = validateForm(questionnaire, updatedResponse);

      set(() => ({
        invalidItems: updatedInvalidItems,
        responseIsValid: Object.keys(updatedInvalidItems).length === 0,
        responseHasErrors: hasErrors(updatedInvalidItems)
      }));
    },
    buildSourceResponse: (questionnaireResponse: QuestionnaireResponse) => {
      const sourceQuestionnaire = questionnaireStore.getState().sourceQuestionnaire;
      // The source response is kept as given - only the updatable response gets repeat instance ids
      const updatableResponse = assignRepeatIds(sourceQuestionnaire, questionnaireResponse);
      const initialInvalidItems = validateForm(sourceQuestionnaire, updatableResponse);

      set(() => ({
        key: generateUniqueId('QR'),
        sourceResponse: questionnaireResponse,
        updatableResponse: updatableResponse,
        updatableResponseItems: createQuestionnaireResponseItemMap(
          sourceQuestionnaire,
          updatableResponse
        ),
        formChangesHistory: [],
        invalidItems: initialInvalidItems,
        requiredItemsIsHighlighted: false,
        responseIsValid: Object.keys(initialInvalidItems).length === 0,
        responseHasErrors: hasErrors(initialInvalidItems)
      }));
    },
    updateResponse: (response: QuestionnaireResponse, isInitialUpdate: boolean) => {
      const sourceQuestionnaire = questionnaireStore.getState().sourceQuestionnaire;
      const updatedResponse = assignRepeatIds(sourceQuestionnaire, response);
      const updatedInvalidItems = validateForm(sourceQuestionnaire, updatedResponse);

      set(() => {
        const stateUpdate = {
          updatableResponse: updatedResponse,
          updatableResponseItems: createQuestionnaireResponseItemMap(
            sourceQuestionnaire,
            updatedResponse
          ),
          invalidItems: updatedInvalidItems,
          responseIsValid: Object.keys(updatedInvalidItems).length === 0,
          responseHasErrors: hasErrors(updatedInvalidItems)
        };

        // If this is the initial update, skip updating the form changes
        if (isInitialUpdate) {
          return stateUpdate;
        }

        // Otherwise update form changes history
        const formChanges = diff(get().updatableResponse, updatedResponse) ?? null;
        return {
          ...stateUpdate,
          formChangesHistory: [...get().formChangesHistory, formChanges]
        };
      });
    },
    setUpdatableResponseAsSaved: (savedResponse: QuestionnaireResponse) => {
      const sourceQuestionnaire = questionnaireStore.getState().sourceQuestionnaire;
      // The source response is kept as given - only the updatable response gets repeat instance ids
      const updatableResponse = assignRepeatIds(sourceQuestionnaire, savedResponse);
      const updatedInvalidItems = validateForm(sourceQuestionnaire, updatableResponse);

      set(() => ({
        key: generateUniqueId('QR'),
        sourceResponse: savedResponse,
        updatableResponse: updatableResponse,
        updatableResponseItems: createQuestionnaireResponseItemMap(
          sourceQuestionnaire,
          updatableResponse
        ),
        formChangesHistory: [],
        invalidItems: updatedInvalidItems,
        responseIsValid: Object.keys(updatedInvalidItems).length === 0,
        responseHasErrors: hasErrors(updatedInvalidItems)
      }));
    },
    setUpdatableResponseAsEmpty: (response: QuestionnaireResponse) => {
      const sourceQuestionnaire = questionnaireStore.getState().sourceQuestionnaire;
      const clearedResponse = assignRepeatIds(sourceQuestionnaire, response);
      const updatedInvalidItems = validateForm(sourceQuestionnaire, clearedResponse);

      set(() => ({
        updatableResponse: clearedResponse,
        updatableResponseItems: createQuestionnaireResponseItemMap(
          sourceQuestionnaire,
          clearedResponse
        ),
        formChangesHistory: [],
        invalidItems: updatedInvalidItems,
        requiredItemsIsHighlighted: false,
        responseIsValid: Object.keys(updatedInvalidItems).length === 0,
        responseHasErrors: hasErrors(updatedInvalidItems)
      }));
    },
    destroySourceResponse: () => {
      const sourceQuestionnaire = questionnaireStore.getState().sourceQuestionnaire;
      set(() => ({
        key: generateUniqueId('QR'),
        sourceResponse: structuredClone(emptyResponse),
        updatableResponse: structuredClone(emptyResponse),
        updatableResponseItems: createQuestionnaireResponseItemMap(
          sourceQuestionnaire,
          structuredClone(emptyResponse)
        ),
        formChangesHistory: [],
        invalidItems: {},
        requiredItemsIsHighlighted: false,
        responseIsValid: true,
        responseHasErrors: false
      }));
    },
    highlightRequiredItems: () =>
      set(() => ({
        requiredItemsIsHighlighted: true
      }))
  })
);

/**
 * QuestionnaireResponse state management store which contains all properties and methods to manage the state of the questionnaire.
 * This is the React version of the store which can be used as React hooks in React functional components.
 * @see {@link QuestionnaireResponseStoreType} for available properties and methods.
 * @see {@link questionnaireResponseStore} for the vanilla store.
 *
 * @author Sean Fong
 */
export const useQuestionnaireResponseStore = createSelectors(questionnaireResponseStore);

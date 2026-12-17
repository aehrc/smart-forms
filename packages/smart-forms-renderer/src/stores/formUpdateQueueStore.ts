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
import type { QuestionnaireResponse } from 'fhir/r4';
import { questionnaireStore } from './questionnaireStore';
import { useQuestionnaireResponseStore } from './questionnaireResponseStore';
import { createSelectors } from './selector';
import { assignRepeatIds } from '../utils/assignRepeatIds';

/**
 * A single form update task, representing a `QuestionnaireResponse` that should be processed.
 */
export interface UpdateTask {
  /** The `QuestionnaireResponse` snapshot used to evaluate calculated expressions */
  questionnaireResponse: QuestionnaireResponse;

  /**
   * Optional flag indicating this update is the first update upon pre-population and form build.
   * Useful for distinguishing initialization updates from subsequent user-triggered updates.
   * Defaults to `false`.
   */
  isInitialUpdate?: boolean;
}

/**
 * Zustand store for managing queued, sequential updates to a FHIR form.
 */
export interface FormUpdateQueueStoreType {
  /** Queue of form update tasks (FIFO) */
  queue: UpdateTask[];

  /** Flag indicating if a task is currently being processed */
  isProcessing: boolean;

  /**
   * Adds a new form update task to the end of the queue.
   * Triggers the queue processor if not already running.
   *
   * @param task - The form update task to enqueue
   */
  enqueueFormUpdate: (task: UpdateTask) => void;

  /**
   * Internal processor that handles one task at a time, in order.
   *
   * - Applies the `updateExpressions` function to the `questionnaireResponse`.
   * - Applies the resulting computed updates.
   * - Updates the `QuestionnaireResponse` store in two phases: immediate and async.
   * - Automatically proceeds to the next task in the queue.
   */
  _startProcessing: () => void;

  /**
   * Discards all queued tasks and stops the task in progress from writing to the stores.
   * Called by `buildForm()`, so that updates made on the previous form are not applied to the new one.
   */
  resetQueue: () => void;
}

// Aborted by resetQueue(), so that a task in progress stops writing to the stores
let queueController = new AbortController();

/**
 * `formUpdateQueueStore` is a Zustand store that serializes asynchronous form update logic.
 *
 * It ensures that each form update task is processed sequentially, one at a time,
 * to avoid race conditions and inconsistent state during expression evaluation.
 *
 * - `enqueueFormUpdate` adds a new task to the end of the queue.
 * - `_startProcessing` handles processing each task and re-triggers itself as needed.
 */
export const formUpdateQueueStore = createStore<FormUpdateQueueStoreType>()((set, get) => ({
  queue: [],
  isProcessing: false,

  enqueueFormUpdate: (task: UpdateTask) => {
    set((state) => ({ queue: [...state.queue, task] }));
    get()._startProcessing();
  },

  _startProcessing: async () => {
    const { isProcessing, queue } = get();

    const updateExpressions = questionnaireStore.getState().updateExpressions;
    const updateResponse = useQuestionnaireResponseStore.getState().updateResponse;

    if (isProcessing || queue.length === 0) {
      return;
    }

    // Read the signal before notifying subscribers: one of them may reset the queue
    const signal = queueController.signal;
    set({ isProcessing: true });
    if (signal.aborted) {
      return;
    }

    /* Process first task in the queue */
    const { isInitialUpdate = false } = queue[0];

    // Assign repeat instance ids once here, so the immediate update and the expression updates
    // below use the same ids
    const questionnaireResponse = assignRepeatIds(
      questionnaireStore.getState().sourceQuestionnaire,
      queue[0].questionnaireResponse
    );

    // Perform an immediate QR update first, then process expressions asynchronously
    updateResponse(questionnaireResponse, isInitialUpdate);
    await updateExpressions(questionnaireResponse, isInitialUpdate, signal);

    // resetQueue() was called: the queue now belongs to the new form, so leave it untouched
    if (signal.aborted) {
      return;
    }

    /* Dequeue first task in and process next task in the queue */
    set((state) => ({
      queue: state.queue.slice(1),
      isProcessing: false
    }));
    get()._startProcessing();
  },

  resetQueue: () => {
    queueController.abort();
    queueController = new AbortController();
    set({ queue: [], isProcessing: false });
  }
}));

export const useFormUpdateQueueStore = createSelectors(formUpdateQueueStore);

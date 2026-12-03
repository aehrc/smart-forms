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

import type { QuestionnaireResponseItemAnswer } from 'fhir/r4';
import { answerHasValue } from './manageForm';

/**
 * What a RepeatItem keeps in local state. Answer values always come from the response - local state
 * only remembers the order of the rows and which rows are blank placeholders (added by the user but
 * not filled in yet, or cleared), since blank rows are not in the response.
 *
 * knownAnswerIds are the ids of the answers in the response when the state was saved. An answer id
 * that is in neither rowIds nor knownAnswerIds means the item's answers were replaced from outside.
 */
export interface RepeatAnswerRowsState {
  rowIds: string[];
  placeholderIds: string[];
  knownAnswerIds: string[];
}

export const emptyRepeatAnswerRowsState: RepeatAnswerRowsState = {
  rowIds: [],
  placeholderIds: [],
  knownAnswerIds: []
};

/**
 * Get the rows a RepeatItem shows: the item's answers from the response, matched to the local rows by
 * answer id, plus the local blank placeholder rows.
 *
 * - A local row whose answer is still in the response shows that answer, so values changed from
 *   outside the component (e.g. by a calculatedExpression) show up.
 * - A placeholder row stays blank, even if the response still has the value it had before it was
 *   cleared (the response can be behind while earlier updates are processed). A placeholder only
 *   gets a value when the user fills it in, which makes it a normal row.
 * - If the response has an answer id the local state does not know, the item's answers were replaced
 *   from outside (e.g. a calculatedExpression gives every new value a new id, and a repopulate gives
 *   new instance ids). The placeholders were positioned among answers that are gone, so they are
 *   dropped. A change that only removes answers does not drop them.
 * - Any other local row whose answer is no longer in the response is dropped.
 * - An answer with no local row yet is inserted after the row of the answer before it in the response.
 * - With no rows at all, a single blank row with emptyRowId is shown.
 *
 * Every answer of a repeating question is given an id by the response store (see `assignRepeatIds()`).
 *
 * @author Leonie Dickson
 */
export function getRepeatAnswerRows(
  state: RepeatAnswerRowsState,
  answers: QuestionnaireResponseItemAnswer[],
  emptyRowId: string
): QuestionnaireResponseItemAnswer[] {
  const answersById = new Map<string, QuestionnaireResponseItemAnswer>();
  for (const answer of answers) {
    if (answer.id) {
      answersById.set(answer.id, answer);
    }
  }

  const knownIds = new Set([...state.rowIds, ...state.knownAnswerIds]);
  const answersReplaced = answers.some((answer) => answer.id && !knownIds.has(answer.id));
  const placeholderIds = answersReplaced ? [] : state.placeholderIds;

  const rows: QuestionnaireResponseItemAnswer[] = [];
  const placedAnswers = new Set<QuestionnaireResponseItemAnswer>();
  for (const rowId of state.rowIds) {
    const answer = answersById.get(rowId);
    if (placeholderIds.includes(rowId)) {
      rows.push({ id: rowId });
      if (answer) {
        // Still has the value it had before it was cleared - the response is behind
        placedAnswers.add(answer);
      }
    } else if (answer) {
      rows.push(answer);
      placedAnswers.add(answer);
    }
  }

  let insertAt = 0;
  for (const answer of answers) {
    if (!placedAnswers.has(answer)) {
      rows.splice(insertAt, 0, answer);
      insertAt++;
      continue;
    }

    const rowIndex = rows.findIndex((row) => row.id === answer.id);
    insertAt = rowIndex + 1;
  }

  return rows.length > 0 ? rows : [{ id: emptyRowId }];
}

/**
 * Get the local state to keep for the given rows: their order, which of them are blank, and the ids
 * of the answers currently in the response.
 *
 * @author Leonie Dickson
 */
export function getRepeatAnswerRowsState(
  rows: QuestionnaireResponseItemAnswer[],
  answers: QuestionnaireResponseItemAnswer[]
): RepeatAnswerRowsState {
  return {
    rowIds: rows.flatMap((row) => (row.id ? [row.id] : [])),
    placeholderIds: rows.flatMap((row) => (row.id && !answerHasValue(row) ? [row.id] : [])),
    knownAnswerIds: answers.flatMap((answer) => (answer.id ? [answer.id] : []))
  };
}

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

/**
 * A row of a repeating component: an answer of a repeating question (RepeatItem), or an instance of
 * a repeating group (RepeatGroup). Rows are matched to the response by id.
 */
export interface RepeatRow {
  id?: string;
}

/**
 * What a repeating component keeps in local state. Row values always come from the response - local
 * state only remembers the order of the rows and which rows are blank placeholders (added by the user
 * but not filled in yet, or cleared), since blank rows are not in the response.
 *
 * knownResponseIds are the ids of the rows in the response when the state was saved. A response id
 * that is in neither rowIds nor knownResponseIds means the rows were replaced from outside.
 */
export interface RepeatRowsState {
  rowIds: string[];
  placeholderIds: string[];
  knownResponseIds: string[];
}

export const emptyRepeatRowsState: RepeatRowsState = {
  rowIds: [],
  placeholderIds: [],
  knownResponseIds: []
};

/**
 * Get the rows a repeating component shows: the rows from the response, matched to the local rows by
 * id, plus the local blank placeholder rows.
 *
 * - A local row that is still in the response shows the response's row, so values changed from
 *   outside the component (e.g. by a calculatedExpression) show up.
 * - A placeholder row stays blank, even if the response still has the value it had before it was
 *   cleared (the response can be behind while earlier updates are processed). A placeholder only
 *   gets a value when the user fills it in, which makes it a normal row.
 * - If the response has a row id the local state does not know, the rows were replaced from outside
 *   (e.g. a calculatedExpression gives every new answer a new id, and a repopulate gives new instance
 *   ids). The placeholders were positioned among rows that are gone, so they are dropped. A change
 *   that only removes rows does not drop them.
 * - Any other local row that is no longer in the response is dropped.
 * - A response row with no local row yet is inserted after the row of the response row before it.
 * - With no rows at all, a single placeholder with emptyRowId is shown.
 *
 * Every answer of a repeating question and every instance of a repeating group is given an id by the
 * response store (see `assignRepeatIds()`).
 *
 * @author Leonie Dickson
 */
export function getRepeatRows<T extends RepeatRow>(
  state: RepeatRowsState,
  responseRows: T[],
  emptyRowId: string,
  createPlaceholder: (id: string) => T
): T[] {
  const responseRowsById = new Map<string, T>();
  for (const responseRow of responseRows) {
    if (responseRow.id) {
      responseRowsById.set(responseRow.id, responseRow);
    }
  }

  const knownIds = new Set([...state.rowIds, ...state.knownResponseIds]);
  const rowsReplaced = responseRows.some(
    (responseRow) => responseRow.id && !knownIds.has(responseRow.id)
  );
  const placeholderIds = rowsReplaced ? [] : state.placeholderIds;

  const rows: T[] = [];
  const placedResponseRows = new Set<T>();
  for (const rowId of state.rowIds) {
    const responseRow = responseRowsById.get(rowId);
    if (placeholderIds.includes(rowId)) {
      rows.push(createPlaceholder(rowId));
      if (responseRow) {
        // Still has the value it had before it was cleared - the response is behind
        placedResponseRows.add(responseRow);
      }
    } else if (responseRow) {
      rows.push(responseRow);
      placedResponseRows.add(responseRow);
    }
  }

  let insertAt = 0;
  for (const responseRow of responseRows) {
    if (!placedResponseRows.has(responseRow)) {
      rows.splice(insertAt, 0, responseRow);
      insertAt++;
      continue;
    }

    const rowIndex = rows.findIndex((row) => row.id === responseRow.id);
    insertAt = rowIndex + 1;
  }

  return rows.length > 0 ? rows : [createPlaceholder(emptyRowId)];
}

/**
 * Get the local state to keep for the given rows: their order, which of them are blank, and the ids
 * of the rows currently in the response.
 *
 * @author Leonie Dickson
 */
export function getRepeatRowsState<T extends RepeatRow>(
  rows: T[],
  responseRows: T[],
  hasValue: (row: T) => boolean
): RepeatRowsState {
  return {
    rowIds: rows.flatMap((row) => (row.id ? [row.id] : [])),
    placeholderIds: rows.flatMap((row) => (row.id && !hasValue(row) ? [row.id] : [])),
    knownResponseIds: responseRows.flatMap((responseRow) =>
      responseRow.id ? [responseRow.id] : []
    )
  };
}

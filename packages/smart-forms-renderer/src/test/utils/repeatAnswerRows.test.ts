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

import { describe, expect, it } from '@jest/globals';
import type { QuestionnaireResponseItemAnswer } from 'fhir/r4';
import type { RepeatAnswerRowsState } from '../../utils/repeatAnswerRows';
import {
  emptyRepeatAnswerRowsState,
  getRepeatAnswerRows,
  getRepeatAnswerRowsState
} from '../../utils/repeatAnswerRows';

function answer(id: string, value: string): QuestionnaireResponseItemAnswer {
  return { id, valueString: value };
}

function state(
  rowIds: string[],
  placeholderIds: string[] = [],
  knownAnswerIds: string[] = []
): RepeatAnswerRowsState {
  return { rowIds, placeholderIds, knownAnswerIds };
}

describe('getRepeatAnswerRows', () => {
  it('shows the answers from the response when there are no local rows yet', () => {
    const answers = [answer('a', 'A'), answer('b', 'B')];

    expect(getRepeatAnswerRows(emptyRepeatAnswerRowsState, answers, 'empty')).toEqual(answers);
  });

  it('shows a single blank row when there are no answers or placeholders', () => {
    expect(getRepeatAnswerRows(emptyRepeatAnswerRowsState, [], 'empty')).toEqual([
      { id: 'empty' }
    ]);
  });

  it('shows the current value of each answer, not the value the row had before', () => {
    const rows = getRepeatAnswerRows(
      state(['a', 'b']),
      [answer('a', 'A changed'), answer('b', 'B')],
      'empty'
    );

    expect(rows).toEqual([answer('a', 'A changed'), answer('b', 'B')]);
  });

  it('keeps blank placeholder rows where they are', () => {
    const rows = getRepeatAnswerRows(
      state(['a', 'blank', 'b'], ['blank']),
      [answer('a', 'A'), answer('b', 'B')],
      'empty'
    );

    expect(rows).toEqual([answer('a', 'A'), { id: 'blank' }, answer('b', 'B')]);
  });

  it('keeps a cleared row blank while the response still has its old value', () => {
    const rows = getRepeatAnswerRows(
      state(['a', 'b'], ['a']),
      [answer('a', 'A'), answer('b', 'B')],
      'empty'
    );

    expect(rows).toEqual([{ id: 'a' }, answer('b', 'B')]);
  });

  it('drops rows whose answer is no longer in the response', () => {
    const rows = getRepeatAnswerRows(state(['a', 'b']), [answer('b', 'B')], 'empty');

    expect(rows).toEqual([answer('b', 'B')]);
  });

  it('puts a new answer after the row of the answer before it in the response', () => {
    const rows = getRepeatAnswerRows(
      state(['b', 'd']),
      [answer('a', 'A'), answer('b', 'B'), answer('c', 'C'), answer('d', 'D')],
      'empty'
    );

    expect(rows).toEqual([
      answer('a', 'A'),
      answer('b', 'B'),
      answer('c', 'C'),
      answer('d', 'D')
    ]);
  });

  it('drops the placeholders when the answers are replaced from outside', () => {
    // e.g. a calculatedExpression replaces every answer, and its new value has a new id
    const rows = getRepeatAnswerRows(
      state(['calc-1', 'x', 'blank', 'y'], ['blank'], ['calc-1', 'x', 'y']),
      [answer('calc-2', 'new calculated value')],
      'empty'
    );

    expect(rows).toEqual([answer('calc-2', 'new calculated value')]);
  });

  it('keeps the placeholders when answers are only removed from outside', () => {
    const rows = getRepeatAnswerRows(
      state(['x', 'blank', 'y'], ['blank'], ['x', 'y']),
      [answer('y', 'Y')],
      'empty'
    );

    expect(rows).toEqual([{ id: 'blank' }, answer('y', 'Y')]);
  });

  it('keeps the placeholders when the response still has answers it had when the state was saved', () => {
    // e.g. a calculated answer was edited and given a new id, and the response is behind
    const rows = getRepeatAnswerRows(
      state(['edited', 'blank'], ['blank'], ['calc-1']),
      [answer('calc-1', 'calculated value')],
      'empty'
    );

    expect(rows).toEqual([answer('calc-1', 'calculated value'), { id: 'blank' }]);
  });

  it('keeps an answer without an id rather than losing it', () => {
    const noId = { valueString: 'no id' };

    expect(getRepeatAnswerRows(emptyRepeatAnswerRowsState, [noId], 'empty')).toEqual([noId]);
  });
});

describe('getRepeatAnswerRowsState', () => {
  it('keeps the row order, marks rows without a value as placeholders, and the answer ids', () => {
    expect(
      getRepeatAnswerRowsState(
        [answer('a', 'A'), { id: 'blank' }, answer('b', 'B')],
        [answer('a', 'A'), answer('old-b', 'B')]
      )
    ).toEqual(state(['a', 'blank', 'b'], ['blank'], ['a', 'old-b']));
  });
});

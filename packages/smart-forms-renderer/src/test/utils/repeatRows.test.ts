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
import type { QuestionnaireResponseItem, QuestionnaireResponseItemAnswer } from 'fhir/r4';
import { answerHasValue, qrItemHasItemsOrAnswer } from '../../utils/manageForm';
import type { RepeatRowsState } from '../../utils/repeatRows';
import { emptyRepeatRowsState, getRepeatRows, getRepeatRowsState } from '../../utils/repeatRows';

function answer(id: string, value: string): QuestionnaireResponseItemAnswer {
  return { id, valueString: value };
}

function state(
  rowIds: string[],
  placeholderIds: string[] = [],
  knownResponseIds: string[] = []
): RepeatRowsState {
  return { rowIds, placeholderIds, knownResponseIds };
}

function placeholder(id: string): QuestionnaireResponseItemAnswer {
  return { id };
}

function rowsOf(
  rowsState: RepeatRowsState,
  answers: QuestionnaireResponseItemAnswer[]
): QuestionnaireResponseItemAnswer[] {
  return getRepeatRows(rowsState, answers, 'empty', placeholder);
}

describe('getRepeatRows', () => {
  it('shows the answers from the response when there are no local rows yet', () => {
    const answers = [answer('a', 'A'), answer('b', 'B')];

    expect(rowsOf(emptyRepeatRowsState, answers)).toEqual(answers);
  });

  it('shows a single blank row when there are no answers or placeholders', () => {
    expect(rowsOf(emptyRepeatRowsState, [])).toEqual([{ id: 'empty' }]);
  });

  it('shows the current value of each answer, not the value the row had before', () => {
    const rows = rowsOf(state(['a', 'b']), [answer('a', 'A changed'), answer('b', 'B')]);

    expect(rows).toEqual([answer('a', 'A changed'), answer('b', 'B')]);
  });

  it('keeps blank placeholder rows where they are', () => {
    const rows = rowsOf(state(['a', 'blank', 'b'], ['blank']), [
      answer('a', 'A'),
      answer('b', 'B')
    ]);

    expect(rows).toEqual([answer('a', 'A'), { id: 'blank' }, answer('b', 'B')]);
  });

  it('keeps a cleared row blank while the response still has its old value', () => {
    const rows = rowsOf(state(['a', 'b'], ['a']), [answer('a', 'A'), answer('b', 'B')]);

    expect(rows).toEqual([{ id: 'a' }, answer('b', 'B')]);
  });

  it('drops rows whose answer is no longer in the response', () => {
    const rows = rowsOf(state(['a', 'b']), [answer('b', 'B')]);

    expect(rows).toEqual([answer('b', 'B')]);
  });

  it('puts a new answer after the row of the answer before it in the response', () => {
    const rows = rowsOf(state(['b', 'd']), [
      answer('a', 'A'),
      answer('b', 'B'),
      answer('c', 'C'),
      answer('d', 'D')
    ]);

    expect(rows).toEqual([answer('a', 'A'), answer('b', 'B'), answer('c', 'C'), answer('d', 'D')]);
  });

  it('drops the placeholders when the answers are replaced from outside', () => {
    // e.g. a calculatedExpression replaces every answer, and its new value has a new id
    const rows = rowsOf(state(['calc-1', 'x', 'blank', 'y'], ['blank'], ['calc-1', 'x', 'y']), [
      answer('calc-2', 'new calculated value')
    ]);

    expect(rows).toEqual([answer('calc-2', 'new calculated value')]);
  });

  it('keeps the placeholders when answers are only removed from outside', () => {
    const rows = rowsOf(state(['x', 'blank', 'y'], ['blank'], ['x', 'y']), [answer('y', 'Y')]);

    expect(rows).toEqual([{ id: 'blank' }, answer('y', 'Y')]);
  });

  it('keeps the placeholders when the response still has answers it had when the state was saved', () => {
    // e.g. a calculated answer was edited and given a new id, and the response is behind
    const rows = rowsOf(state(['edited', 'blank'], ['blank'], ['calc-1']), [
      answer('calc-1', 'calculated value')
    ]);

    expect(rows).toEqual([answer('calc-1', 'calculated value'), { id: 'blank' }]);
  });

  it('keeps an answer without an id rather than losing it', () => {
    const noId = { valueString: 'no id' };

    expect(rowsOf(emptyRepeatRowsState, [noId])).toEqual([noId]);
  });

  it('works with repeat group instances, using the given placeholder', () => {
    const instance = (id: string, value: string): QuestionnaireResponseItem => ({
      id,
      linkId: 'group',
      item: [{ linkId: 'note', answer: [{ valueString: value }] }]
    });
    const groupPlaceholder = (id: string): QuestionnaireResponseItem => ({ id, linkId: 'group' });

    const rows = getRepeatRows(
      state(['a', 'added'], ['added'], ['a']),
      [instance('a', 'A changed')],
      'empty',
      groupPlaceholder
    );
    expect(rows).toEqual([instance('a', 'A changed'), groupPlaceholder('added')]);

    expect(getRepeatRows(emptyRepeatRowsState, [], 'empty', groupPlaceholder)).toEqual([
      groupPlaceholder('empty')
    ]);
  });
});

describe('getRepeatRowsState', () => {
  it('keeps the row order, marks rows without a value as placeholders, and keeps the response ids', () => {
    expect(
      getRepeatRowsState(
        [answer('a', 'A'), { id: 'blank' }, answer('b', 'B')],
        [answer('a', 'A'), answer('old-b', 'B')],
        answerHasValue
      )
    ).toEqual(state(['a', 'blank', 'b'], ['blank'], ['a', 'old-b']));
  });

  it('uses the given check for which rows have a value', () => {
    const filled: QuestionnaireResponseItem = {
      id: 'a',
      linkId: 'group',
      item: [{ linkId: 'note', answer: [{ valueString: 'A' }] }]
    };
    const added: QuestionnaireResponseItem = { id: 'added', linkId: 'group' };

    expect(getRepeatRowsState([filled, added], [filled], qrItemHasItemsOrAnswer)).toEqual(
      state(['a', 'added'], ['added'], ['a'])
    );
  });
});

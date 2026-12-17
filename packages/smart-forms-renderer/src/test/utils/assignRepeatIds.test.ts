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

import { describe, expect, it, jest } from '@jest/globals';
import type { Questionnaire, QuestionnaireResponse, QuestionnaireResponseItem } from 'fhir/r4';
import { assignRepeatIds } from '../../utils/assignRepeatIds';

jest.mock('nanoid', () => {
  let count = 0;
  return { nanoid: () => `id-${++count}` };
});

const checkboxControl = {
  url: 'http://hl7.org/fhir/StructureDefinition/questionnaire-itemControl',
  valueCodeableConcept: {
    coding: [{ system: 'http://hl7.org/fhir/questionnaire-item-control', code: 'check-box' }]
  }
};

const questionnaire: Questionnaire = {
  resourceType: 'Questionnaire',
  status: 'draft',
  item: [
    { linkId: 'single', type: 'string' },
    { linkId: 'repeat-question', type: 'string', repeats: true },
    {
      linkId: 'checkbox',
      type: 'choice',
      repeats: true,
      extension: [checkboxControl],
      answerOption: [{ valueString: 'a' }, { valueString: 'b' }]
    },
    {
      linkId: 'repeat-group',
      type: 'group',
      repeats: true,
      item: [
        { linkId: 'note', type: 'string' },
        {
          linkId: 'inner-repeat-group',
          type: 'group',
          repeats: true,
          item: [{ linkId: 'inner-note', type: 'string' }]
        }
      ]
    },
    {
      linkId: 'outer',
      type: 'group',
      item: [
        {
          linkId: 'nested-repeat-group',
          type: 'group',
          repeats: true,
          item: [{ linkId: 'nested-note', type: 'string' }]
        },
        { linkId: 'nested-repeat-question', type: 'string', repeats: true }
      ]
    },
    {
      linkId: 'parent-question',
      type: 'boolean',
      item: [{ linkId: 'child-repeat-question', type: 'string', repeats: true }]
    }
  ]
};

function response(items: QuestionnaireResponseItem[]): QuestionnaireResponse {
  return { resourceType: 'QuestionnaireResponse', status: 'in-progress', item: items };
}

function stringItem(linkId: string, ...values: string[]): QuestionnaireResponseItem {
  return { linkId, answer: values.map((value) => ({ valueString: value })) };
}

function groupInstance(
  linkId: string,
  items: QuestionnaireResponseItem[],
  id?: string
): QuestionnaireResponseItem {
  return { ...(id && { id }), linkId, item: items };
}

describe('assignRepeatIds', () => {
  it('gives every repeating group instance an id and keeps existing ids', () => {
    const result = assignRepeatIds(
      questionnaire,
      response([
        groupInstance('repeat-group', [stringItem('note', 'n1')], 'existing-id'),
        groupInstance('repeat-group', [stringItem('note', 'n2')])
      ])
    );

    const instances = result.item ?? [];
    expect(instances[0].id).toBe('existing-id');
    expect(instances[1].id).toMatch(/^repeat-group-repeat-id-\d+$/);
    expect(instances[1].item).toEqual([stringItem('note', 'n2')]);
  });

  it('gives every answer of a repeating question an id and keeps existing ids', () => {
    const result = assignRepeatIds(
      questionnaire,
      response([
        {
          linkId: 'repeat-question',
          answer: [{ id: 'existing-id', valueString: 'a' }, { valueString: 'b' }]
        }
      ])
    );

    const answers = result.item?.[0].answer ?? [];
    expect(answers[0]).toEqual({ id: 'existing-id', valueString: 'a' });
    expect(answers[1].id).toMatch(/^repeat-question-repeat-id-\d+$/);
    expect(answers[1].valueString).toBe('b');
  });

  it('keeps calculated answer ids', () => {
    const calculatedAnswer = {
      id: 'repeat-question-calculatedExpression-abc',
      valueString: 'calculated'
    };

    const result = assignRepeatIds(
      questionnaire,
      response([{ linkId: 'repeat-question', answer: [calculatedAnswer] }])
    );

    expect(result.item?.[0].answer).toEqual([calculatedAnswer]);
  });

  it('does not give ids to the answers of non-repeating questions or repeating checkboxes', () => {
    const input = response([
      stringItem('single', 'x'),
      { linkId: 'checkbox', answer: [{ valueString: 'a' }, { valueString: 'b' }] }
    ]);

    expect(assignRepeatIds(questionnaire, input)).toBe(input);
  });

  it('gives ids to repeat instances at any depth', () => {
    const result = assignRepeatIds(
      questionnaire,
      response([
        groupInstance('repeat-group', [
          groupInstance('inner-repeat-group', [stringItem('inner-note', 'i1')]),
          groupInstance('inner-repeat-group', [stringItem('inner-note', 'i2')])
        ]),
        groupInstance('outer', [
          groupInstance('nested-repeat-group', [stringItem('nested-note', 'n1')]),
          stringItem('nested-repeat-question', 'q1', 'q2')
        ]),
        {
          linkId: 'parent-question',
          answer: [{ valueBoolean: true, item: [stringItem('child-repeat-question', 'c1')] }]
        }
      ])
    );

    const [repeatGroup, outer, parentQuestion] = result.item ?? [];

    expect(repeatGroup.id).toBeDefined();
    expect(repeatGroup.item?.map((item) => item.id)).toEqual([
      expect.stringMatching(/^inner-repeat-group-repeat-/),
      expect.stringMatching(/^inner-repeat-group-repeat-/)
    ]);

    // A non-repeating group gets no id of its own
    expect(outer.id).toBeUndefined();
    expect(outer.item?.[0].id).toMatch(/^nested-repeat-group-repeat-/);
    expect(outer.item?.[1].answer?.map((answer) => answer.id)).toEqual([
      expect.stringMatching(/^nested-repeat-question-repeat-/),
      expect.stringMatching(/^nested-repeat-question-repeat-/)
    ]);

    expect(parentQuestion.answer?.[0].id).toBeUndefined();
    expect(parentQuestion.answer?.[0].item?.[0].answer?.[0].id).toMatch(
      /^child-repeat-question-repeat-/
    );
  });

  it('replaces an id already used by an earlier instance or answer', () => {
    const result = assignRepeatIds(
      questionnaire,
      response([
        groupInstance('repeat-group', [stringItem('note', 'n1')], 'same-id'),
        groupInstance('repeat-group', [stringItem('note', 'n2')], 'same-id'),
        {
          linkId: 'repeat-question',
          answer: [
            { id: 'same-answer-id', valueString: 'a' },
            { id: 'same-answer-id', valueString: 'b' }
          ]
        }
      ])
    );

    const [first, second, repeatQuestion] = result.item ?? [];
    expect(first.id).toBe('same-id');
    expect(second.id).not.toBe('same-id');
    expect(repeatQuestion.answer?.[0].id).toBe('same-answer-id');
    expect(repeatQuestion.answer?.[1].id).not.toBe('same-answer-id');
  });

  it('replaces an instance id already used by an instance under a different parent', () => {
    const result = assignRepeatIds(
      questionnaire,
      response([
        groupInstance(
          'repeat-group',
          [groupInstance('inner-repeat-group', [stringItem('inner-note', 'a')], '1')],
          'outer-a'
        ),
        groupInstance(
          'repeat-group',
          [groupInstance('inner-repeat-group', [stringItem('inner-note', 'b')], '1')],
          'outer-b'
        )
      ])
    );

    const [outerA, outerB] = result.item ?? [];
    expect(outerA.id).toBe('outer-a');
    expect(outerB.id).toBe('outer-b');
    expect(outerA.item?.[0].id).toBe('1');
    expect(outerB.item?.[0].id).not.toBe('1');
    expect(assignRepeatIds(questionnaire, result)).toBe(result);
  });

  it('returns the same response when every instance already has an id', () => {
    const once = assignRepeatIds(
      questionnaire,
      response([
        groupInstance('repeat-group', [stringItem('note', 'n1')]),
        stringItem('repeat-question', 'a', 'b')
      ])
    );

    expect(assignRepeatIds(questionnaire, once)).toBe(once);
  });

  it('does not mutate the response it is given', () => {
    const input = response([
      groupInstance('repeat-group', [stringItem('note', 'n1')]),
      stringItem('single', 'x')
    ]);
    const inputCopy = structuredClone(input);

    const result = assignRepeatIds(questionnaire, input);

    expect(input).toEqual(inputCopy);
    // Items with nothing to assign are reused rather than copied
    expect(result.item?.[1]).toBe(input.item?.[1]);
  });

  it('leaves items that are not in the questionnaire unchanged', () => {
    const input = response([groupInstance('unknown', [stringItem('note', 'n1')])]);

    expect(assignRepeatIds(questionnaire, input)).toBe(input);
  });
});

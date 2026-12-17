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
import type { Questionnaire, QuestionnaireResponse, QuestionnaireResponseItem } from 'fhir/r4';
import type { CalculatedExpression } from '../../interfaces/calculatedExpression.interface';
import { applyCalculatedExpressionValuesToNewInstances } from '../../utils/calculatedExpression';

const questionnaire: Questionnaire = {
  resourceType: 'Questionnaire',
  status: 'draft',
  item: [
    { linkId: 'source', type: 'string' },
    {
      linkId: 'repeat-group',
      type: 'group',
      repeats: true,
      item: [
        { linkId: 'note', type: 'string' },
        { linkId: 'calc', type: 'string' },
        { linkId: 'repeating-calc', type: 'string', repeats: true },
        {
          linkId: 'sub-group',
          type: 'group',
          item: [{ linkId: 'sub-calc', type: 'string' }]
        },
        {
          linkId: 'nested-repeat',
          type: 'group',
          repeats: true,
          item: [
            { linkId: 'nested-note', type: 'string' },
            { linkId: 'nested-calc', type: 'string' }
          ]
        }
      ]
    },
    { linkId: 'top-calc', type: 'string' }
  ]
};

function answered(linkId: string, value: string): QuestionnaireResponseItem {
  return { linkId, answer: [{ valueString: value }] };
}

function instance(
  linkId: string,
  id: string | undefined,
  children: QuestionnaireResponseItem[]
): QuestionnaireResponseItem {
  return { ...(id && { id }), linkId, item: children };
}

function response(items: QuestionnaireResponseItem[]): QuestionnaireResponse {
  return { resourceType: 'QuestionnaireResponse', status: 'in-progress', item: items };
}

function calcExpressions(
  values: Record<
    string,
    { value: string | string[] | null | undefined; appliedInstanceIds?: string[] }
  >
): Record<string, CalculatedExpression[]> {
  return Object.fromEntries(
    Object.entries(values).map(([linkId, { value, appliedInstanceIds }]) => [
      linkId,
      [
        {
          from: 'item' as const,
          expression: `%${linkId}`,
          value,
          ...(appliedInstanceIds && { appliedInstanceIds })
        }
      ]
    ])
  );
}

function fillNewInstances(
  items: QuestionnaireResponseItem[],
  calculatedExpressions: Record<string, CalculatedExpression[]>
) {
  return applyCalculatedExpressionValuesToNewInstances(
    questionnaire,
    response(items),
    {},
    calculatedExpressions,
    {},
    'https://example.test/fhir'
  );
}

// [linkId, valueString] of each child of each instance with the given linkId
function instanceValues(items: QuestionnaireResponseItem[] | undefined, linkId: string) {
  return (items ?? [])
    .filter((item) => item.linkId === linkId)
    .map((item) => item.item?.map((child) => [child.linkId, child.answer?.[0]?.valueString]));
}

function appliedInstanceIds(
  calculatedExpressions: Record<string, CalculatedExpression[]>,
  linkId: string
) {
  return calculatedExpressions[linkId][0].appliedInstanceIds;
}

describe('applyCalculatedExpressionValuesToNewInstances', () => {
  it('writes the current value into an instance it has not been written into', async () => {
    const result = await fillNewInstances(
      [
        instance('repeat-group', 'seen', [answered('note', 'n1'), answered('calc', 'abc')]),
        instance('repeat-group', 'new', [answered('note', 'n2')])
      ],
      calcExpressions({ calc: { value: 'abc', appliedInstanceIds: ['seen'] } })
    );

    expect(result.isUpdated).toBe(true);
    expect(instanceValues(result.updatedResponse.item, 'repeat-group')).toEqual([
      [
        ['note', 'n1'],
        ['calc', 'abc']
      ],
      [
        ['note', 'n2'],
        ['calc', 'abc']
      ]
    ]);
    expect(result.updatedResponse.item?.map((item) => item.id)).toEqual(['seen', 'new']);
    expect(appliedInstanceIds(result.updatedCalculatedExpressions, 'calc')).toEqual([
      'seen',
      'new'
    ]);
  });

  it('leaves an instance it has seen alone, so an answer the user cleared stays cleared', async () => {
    const items = [instance('repeat-group', 'seen', [answered('note', 'n1')])];
    const result = await fillNewInstances(
      items,
      calcExpressions({ calc: { value: 'abc', appliedInstanceIds: ['seen'] } })
    );

    expect(result.isUpdated).toBe(false);
    expect(result.updatedResponse.item).toEqual(items);
  });

  it('keeps an answer a new instance already has, e.g. one the user typed into the calculated item', async () => {
    const items = [instance('repeat-group', 'new', [answered('calc', 'typed by user')])];
    const result = await fillNewInstances(items, calcExpressions({ calc: { value: 'abc' } }));

    expect(result.isUpdated).toBe(false);
    expect(result.updatedResponse.item).toEqual(items);
    expect(appliedInstanceIds(result.updatedCalculatedExpressions, 'calc')).toEqual(['new']);
  });

  it('forgets instances that are no longer in the response', async () => {
    const result = await fillNewInstances(
      [instance('repeat-group', 'kept', [answered('note', 'n1'), answered('calc', 'abc')])],
      calcExpressions({ calc: { value: 'abc', appliedInstanceIds: ['removed', 'kept'] } })
    );

    expect(appliedInstanceIds(result.updatedCalculatedExpressions, 'calc')).toEqual(['kept']);
  });

  it('writes nothing for an empty or unevaluated value', async () => {
    const items = [instance('repeat-group', 'new', [answered('note', 'n1')])];

    const emptyResult = await fillNewInstances(items, calcExpressions({ calc: { value: null } }));
    expect(emptyResult.isUpdated).toBe(false);
    expect(emptyResult.updatedResponse.item).toEqual(items);
    expect(appliedInstanceIds(emptyResult.updatedCalculatedExpressions, 'calc')).toEqual(['new']);

    const unevaluatedResult = await fillNewInstances(
      items,
      calcExpressions({ calc: { value: undefined } })
    );
    expect(unevaluatedResult.isUpdated).toBe(false);
    expect(appliedInstanceIds(unevaluatedResult.updatedCalculatedExpressions, 'calc')).toBe(
      undefined
    );
  });

  it('ignores instances without an id and items outside repeat groups', async () => {
    const items = [
      instance('repeat-group', undefined, [answered('note', 'n1')]),
      answered('source', 'abc')
    ];
    const result = await fillNewInstances(
      items,
      calcExpressions({ calc: { value: 'abc' }, 'top-calc': { value: 'abc' } })
    );

    expect(result.isUpdated).toBe(false);
    expect(result.updatedResponse.item).toEqual(items);
  });

  it('fills nested repeat group instances by their own ids', async () => {
    const result = await fillNewInstances(
      [
        instance('repeat-group', 'outer', [
          answered('note', 'n1'),
          answered('calc', 'abc'),
          instance('nested-repeat', 'nested-seen', [answered('nested-note', 'a')]),
          instance('nested-repeat', 'nested-new', [answered('nested-note', 'b')])
        ])
      ],
      calcExpressions({
        calc: { value: 'abc', appliedInstanceIds: ['outer'] },
        'nested-calc': { value: 'xyz', appliedInstanceIds: ['nested-seen'] }
      })
    );

    expect(result.isUpdated).toBe(true);
    const outer = result.updatedResponse.item?.[0];
    expect(instanceValues(outer?.item, 'nested-repeat')).toEqual([
      [['nested-note', 'a']],
      [
        ['nested-note', 'b'],
        ['nested-calc', 'xyz']
      ]
    ]);
    expect(outer?.item?.filter((item) => item.linkId === 'nested-repeat').map((i) => i.id)).toEqual(
      ['nested-seen', 'nested-new']
    );
    expect(appliedInstanceIds(result.updatedCalculatedExpressions, 'nested-calc')).toEqual([
      'nested-seen',
      'nested-new'
    ]);
  });

  it('fills a new outer instance and its new nested instances together', async () => {
    const result = await fillNewInstances(
      [
        instance('repeat-group', 'outer-new', [
          answered('note', 'n1'),
          instance('nested-repeat', 'nested-new', [answered('nested-note', 'b')])
        ])
      ],
      calcExpressions({ calc: { value: 'abc' }, 'nested-calc': { value: 'xyz' } })
    );

    const outer = result.updatedResponse.item?.[0];
    expect(outer?.id).toBe('outer-new');
    expect(outer?.item?.map((item) => item.linkId)).toEqual(['note', 'calc', 'nested-repeat']);
    expect(instanceValues(outer?.item, 'nested-repeat')).toEqual([
      [
        ['nested-note', 'b'],
        ['nested-calc', 'xyz']
      ]
    ]);
  });

  it('creates the non-repeating group a calculated item sits in, inside the instance', async () => {
    const result = await fillNewInstances(
      [instance('repeat-group', 'new', [answered('note', 'n1')])],
      calcExpressions({ 'sub-calc': { value: 'abc' } })
    );

    const filled = result.updatedResponse.item?.[0];
    expect(filled?.id).toBe('new');
    expect(filled?.item?.map((item) => item.linkId)).toEqual(['note', 'sub-group']);
    expect(
      filled?.item?.find((item) => item.linkId === 'sub-group')?.item?.[0]?.answer?.[0]
    ).toMatchObject({ valueString: 'abc' });
  });

  it('writes all the answers of a repeating calculated item', async () => {
    const result = await fillNewInstances(
      [instance('repeat-group', 'new', [answered('note', 'n1')])],
      calcExpressions({ 'repeating-calc': { value: ['a', 'b'] } })
    );

    const repeatingCalc = result.updatedResponse.item?.[0].item?.find(
      (item) => item.linkId === 'repeating-calc'
    );
    expect(repeatingCalc?.answer?.map((answer) => answer.valueString)).toEqual(['a', 'b']);
  });
});

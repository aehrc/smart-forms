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
import type { Questionnaire, QuestionnaireResponse } from 'fhir/r4';
import { removeEmptyAnswersFromResponse } from '../utils/removeEmptyAnswers';

const questionnaire: Questionnaire = {
  resourceType: 'Questionnaire',
  status: 'active',
  item: [
    {
      linkId: 'parent',
      type: 'string',
      repeats: true,
      item: [
        { linkId: 'child-a', type: 'string' },
        { linkId: 'child-b', type: 'string' }
      ]
    },
    {
      linkId: 'group',
      type: 'group',
      item: [
        { linkId: 'group-child-a', type: 'string' },
        { linkId: 'group-child-b', type: 'string' }
      ]
    }
  ]
};

function cleanItems(qrItems: QuestionnaireResponse['item']) {
  return removeEmptyAnswersFromResponse(questionnaire, {
    resourceType: 'QuestionnaireResponse',
    status: 'in-progress',
    item: qrItems
  }).item;
}

describe('removeEmptyAnswersFromResponse', () => {
  it('removes empty answers from child items nested within the answers of a question', () => {
    const result = cleanItems([
      {
        linkId: 'parent',
        answer: [
          {
            valueString: 'first',
            item: [
              { linkId: 'child-a', answer: [{ valueString: '' }] },
              { linkId: 'child-b', answer: [{ valueString: 'kept' }] }
            ]
          },
          {
            valueString: 'second',
            item: [{ linkId: 'child-a', answer: [{ valueString: 'also kept' }] }]
          }
        ]
      }
    ]);

    expect(result).toEqual([
      {
        linkId: 'parent',
        answer: [
          {
            valueString: 'first',
            item: [{ linkId: 'child-b', answer: [{ valueString: 'kept' }] }]
          },
          {
            valueString: 'second',
            item: [{ linkId: 'child-a', answer: [{ valueString: 'also kept' }] }]
          }
        ]
      }
    ]);
  });

  it('keeps an answer but removes its item property when none of its child items remain', () => {
    const result = cleanItems([
      {
        linkId: 'parent',
        answer: [
          { valueString: 'first', item: [{ linkId: 'child-a', answer: [{ valueString: '' }] }] }
        ]
      }
    ]);

    expect(result).toEqual([{ linkId: 'parent', answer: [{ valueString: 'first' }] }]);
  });

  it('keeps an answer without a value if it has child items', () => {
    const result = cleanItems([
      {
        linkId: 'parent',
        answer: [{ item: [{ linkId: 'child-a', answer: [{ valueString: 'kept' }] }] }]
      }
    ]);

    expect(result).toEqual([
      {
        linkId: 'parent',
        answer: [{ item: [{ linkId: 'child-a', answer: [{ valueString: 'kept' }] }] }]
      }
    ]);
  });

  it('removes an answer without a value, and its item, if all of its child items are empty', () => {
    const result = cleanItems([
      {
        linkId: 'parent',
        answer: [{ item: [{ linkId: 'child-a', answer: [{ valueString: '' }] }] }]
      }
    ]);

    expect(result).toEqual([]);
  });

  it('keeps an answer with a value and an empty item array', () => {
    const result = cleanItems([{ linkId: 'parent', answer: [{ valueString: 'x', item: [] }] }]);

    expect(result).toEqual([{ linkId: 'parent', answer: [{ valueString: 'x' }] }]);
  });

  it('removes empty answers from the child items of a group', () => {
    const result = cleanItems([
      {
        linkId: 'group',
        item: [
          { linkId: 'group-child-a', answer: [{ valueString: '' }] },
          { linkId: 'group-child-b', answer: [{ valueString: 'kept' }] }
        ]
      }
    ]);

    expect(result).toEqual([
      { linkId: 'group', item: [{ linkId: 'group-child-b', answer: [{ valueString: 'kept' }] }] }
    ]);
  });
});

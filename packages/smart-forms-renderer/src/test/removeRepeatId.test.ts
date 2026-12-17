/// <reference types="jest" />
/// <reference types="@testing-library/jest-dom" />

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

import { removeInternalRepeatIdsRecursive } from '../utils/removeRepeatId';
import type { QuestionnaireItem, QuestionnaireResponseItem } from 'fhir/r4';

describe('removeRepeatId', () => {
  describe('removeInternalRepeatIdsRecursive', () => {
    it('should handle null qrItemOrItems', () => {
      const qItem: QuestionnaireItem = {
        linkId: 'test-item',
        type: 'string',
        text: 'Test item'
      };

      const result = removeInternalRepeatIdsRecursive(qItem, null);

      expect(result).toBeNull();
    });

    it('should remove internal repeatId from answers', () => {
      const qItem: QuestionnaireItem = {
        linkId: 'test-item',
        type: 'string',
        text: 'Test item'
      };

      const qrItem: QuestionnaireResponseItem = {
        linkId: 'test-item',
        answer: [
          { id: 'internal-repeat-id-1', valueString: 'answer1' },
          { id: 'internal-repeat-id-2', valueString: 'answer2' }
        ]
      };

      const result = removeInternalRepeatIdsRecursive(qItem, qrItem) as QuestionnaireResponseItem;

      expect(result).toBeDefined();
      expect(result.linkId).toBe('test-item');
      expect(result.answer).toHaveLength(2);
      expect(result.answer![0]).not.toHaveProperty('id');
      expect(result.answer![0].valueString).toBe('answer1');
      expect(result.answer![1]).not.toHaveProperty('id');
      expect(result.answer![1].valueString).toBe('answer2');
    });

    it('should preserve qItem text when present', () => {
      const qItem: QuestionnaireItem = {
        linkId: 'test-item',
        type: 'string',
        text: 'Test item text'
      };

      const qrItem: QuestionnaireResponseItem = {
        linkId: 'test-item',
        answer: [{ valueString: 'answer' }]
      };

      const result = removeInternalRepeatIdsRecursive(qItem, qrItem) as QuestionnaireResponseItem;

      expect(result.text).toBe('Test item text');
    });

    it('should preserve definition from qItem when present', () => {
      const qItem: QuestionnaireItem = {
        linkId: 'test-item',
        type: 'boolean',
        text: 'Has triple negative breast cancer',
        definition: 'http://example.org/fhir/StructureDefinition/IsTNBCFeature#Observation.value[x]'
      };

      const qrItem: QuestionnaireResponseItem = {
        linkId: 'test-item',
        definition:
          'http://example.org/fhir/StructureDefinition/IsTNBCFeature#Observation.value[x]',
        text: 'Has triple negative breast cancer',
        answer: [{ valueBoolean: true }]
      };

      const result = removeInternalRepeatIdsRecursive(qItem, qrItem) as QuestionnaireResponseItem;

      expect(result.definition).toBe(
        'http://example.org/fhir/StructureDefinition/IsTNBCFeature#Observation.value[x]'
      );
    });

    it('should preserve definition on nested group and child items', () => {
      const qItem: QuestionnaireItem = {
        linkId: '1',
        type: 'group',
        text: 'IsTNBCFeature',
        definition: 'http://example.org/fhir/StructureDefinition/IsTNBCFeature',
        item: [
          {
            linkId: '1.1',
            type: 'boolean',
            text: 'Has triple negative breast cancer',
            definition:
              'http://example.org/fhir/StructureDefinition/IsTNBCFeature#Observation.value[x]'
          }
        ]
      };

      const qrItem: QuestionnaireResponseItem = {
        linkId: '1',
        definition: 'http://example.org/fhir/StructureDefinition/IsTNBCFeature',
        text: 'IsTNBCFeature',
        item: [
          {
            linkId: '1.1',
            definition:
              'http://example.org/fhir/StructureDefinition/IsTNBCFeature#Observation.value[x]',
            text: 'Has triple negative breast cancer',
            answer: [{ valueBoolean: true }]
          }
        ]
      };

      const result = removeInternalRepeatIdsRecursive(qItem, qrItem) as QuestionnaireResponseItem;

      expect(result.definition).toBe('http://example.org/fhir/StructureDefinition/IsTNBCFeature');
      expect(result.item![0].definition).toBe(
        'http://example.org/fhir/StructureDefinition/IsTNBCFeature#Observation.value[x]'
      );
    });

    it('should not include definition property when qItem has none', () => {
      const qItem: QuestionnaireItem = {
        linkId: 'test-item',
        type: 'string',
        text: 'No definition here'
      };

      const qrItem: QuestionnaireResponseItem = {
        linkId: 'test-item',
        answer: [{ valueString: 'answer' }]
      };

      const result = removeInternalRepeatIdsRecursive(qItem, qrItem) as QuestionnaireResponseItem;

      expect(result).not.toHaveProperty('definition');
    });

    it('should handle empty answers correctly', () => {
      const qItem: QuestionnaireItem = {
        linkId: 'test-item',
        type: 'string',
        text: 'Test item'
      };

      const qrItem: QuestionnaireResponseItem = {
        linkId: 'test-item',
        answer: []
      };

      const result = removeInternalRepeatIdsRecursive(qItem, qrItem) as QuestionnaireResponseItem;

      expect(result).toBeDefined();
      expect(result.linkId).toBe('test-item');
      expect(result).not.toHaveProperty('answer');
    });

    it('should filter out empty answers after removing ids', () => {
      const qItem: QuestionnaireItem = {
        linkId: 'test-item',
        type: 'string',
        text: 'Test item'
      };

      const qrItem: QuestionnaireResponseItem = {
        linkId: 'test-item',
        answer: [
          { id: 'internal-repeat-id-1', valueString: 'answer1' },
          { id: 'internal-repeat-id-2' }, // Only has id, should be filtered out
          { id: 'internal-repeat-id-3', valueString: 'answer3' }
        ]
      };

      const result = removeInternalRepeatIdsRecursive(qItem, qrItem) as QuestionnaireResponseItem;

      expect(result.answer).toHaveLength(2);
      expect(result.answer![0].valueString).toBe('answer1');
      expect(result.answer![1].valueString).toBe('answer3');
    });

    it('should handle nested items recursively', () => {
      const qItem: QuestionnaireItem = {
        linkId: 'parent-group',
        type: 'group',
        text: 'Parent group',
        item: [
          {
            linkId: 'child-item',
            type: 'string',
            text: 'Child item'
          }
        ]
      };

      const qrItem: QuestionnaireResponseItem = {
        linkId: 'parent-group',
        item: [
          {
            linkId: 'child-item',
            answer: [{ id: 'internal-repeat-id', valueString: 'child answer' }]
          }
        ]
      };

      const result = removeInternalRepeatIdsRecursive(qItem, qrItem) as QuestionnaireResponseItem;

      expect(result).toBeDefined();
      expect(result.linkId).toBe('parent-group');
      expect(result.item).toHaveLength(1);
      expect(result.item![0].linkId).toBe('child-item');
      expect(result.item![0].answer![0]).not.toHaveProperty('id');
      expect(result.item![0].answer![0].valueString).toBe('child answer');
    });

    it('should handle repeat group arrays', () => {
      const qItem: QuestionnaireItem = {
        linkId: 'repeat-group',
        type: 'group',
        text: 'Repeat group',
        item: [
          {
            linkId: 'child-item',
            type: 'string',
            text: 'Child item'
          }
        ]
      };

      const qrItems: QuestionnaireResponseItem[] = [
        {
          linkId: 'repeat-group',
          item: [
            {
              linkId: 'child-item',
              answer: [{ id: 'internal-repeat-id-1', valueString: 'first instance' }]
            }
          ]
        },
        {
          linkId: 'repeat-group',
          item: [
            {
              linkId: 'child-item',
              answer: [{ id: 'internal-repeat-id-2', valueString: 'second instance' }]
            }
          ]
        }
      ];

      const result = removeInternalRepeatIdsRecursive(
        qItem,
        qrItems
      ) as QuestionnaireResponseItem[];

      expect(Array.isArray(result)).toBe(true);
      expect(result).toHaveLength(2);

      expect(result[0].linkId).toBe('repeat-group');
      expect(result[0].item![0].answer![0]).not.toHaveProperty('id');
      expect(result[0].item![0].answer![0].valueString).toBe('first instance');

      expect(result[1].linkId).toBe('repeat-group');
      expect(result[1].item![0].answer![0]).not.toHaveProperty('id');
      expect(result[1].item![0].answer![0].valueString).toBe('second instance');
    });

    it('should handle repeat group with no child items', () => {
      const qItem: QuestionnaireItem = {
        linkId: 'repeat-group',
        type: 'group',
        text: 'Repeat group'
        // no item property to cover line 77
      };

      const qrItems: QuestionnaireResponseItem[] = [
        {
          linkId: 'repeat-group'
        }
      ];

      const result = removeInternalRepeatIdsRecursive(qItem, qrItems);

      expect(Array.isArray(result)).toBe(true);
      expect(result).toHaveLength(0); // Should return empty array when no child items
    });

    it('should exclude null results from repeat group processing', () => {
      const qItem: QuestionnaireItem = {
        linkId: 'repeat-group',
        type: 'group',
        text: 'Repeat group',
        item: [
          {
            linkId: 'child-item',
            type: 'string',
            text: 'Child item'
          }
        ]
      };

      const qrItems: QuestionnaireResponseItem[] = [
        {
          linkId: 'repeat-group',
          item: [
            {
              linkId: 'child-item',
              answer: [{ valueString: 'valid answer' }]
            }
          ]
        }
      ];

      const result = removeInternalRepeatIdsRecursive(
        qItem,
        qrItems
      ) as QuestionnaireResponseItem[];

      expect(Array.isArray(result)).toBe(true);
      expect(result).toHaveLength(1);
      expect(result[0]).toBeDefined();
      expect(result[0].linkId).toBe('repeat-group');
    });

    it('should remove internal ids from child items nested in answers', () => {
      const qItem: QuestionnaireItem = {
        linkId: 'parent',
        type: 'boolean',
        item: [
          {
            linkId: 'nested-rg',
            type: 'group',
            repeats: true,
            item: [{ linkId: 'nested-text', type: 'string' }]
          },
          { linkId: 'nested-repeat-q', type: 'string', repeats: true }
        ]
      };

      const qrItem: QuestionnaireResponseItem = {
        linkId: 'parent',
        answer: [
          {
            id: 'parent-answer-id',
            valueBoolean: true,
            item: [
              {
                id: 'nested-rg-repeat-1',
                linkId: 'nested-rg',
                item: [{ linkId: 'nested-text', answer: [{ valueString: 'a' }] }]
              },
              {
                id: 'nested-rg-repeat-2',
                linkId: 'nested-rg',
                item: [{ linkId: 'nested-text', answer: [{ valueString: 'b' }] }]
              },
              {
                linkId: 'nested-repeat-q',
                answer: [
                  { id: 'nested-repeat-q-1', valueString: 'x' },
                  { id: 'nested-repeat-q-2', valueString: 'y' }
                ]
              }
            ]
          }
        ]
      };

      const result = removeInternalRepeatIdsRecursive(qItem, qrItem) as QuestionnaireResponseItem;

      expect(result).toEqual({
        linkId: 'parent',
        answer: [
          {
            valueBoolean: true,
            item: [
              {
                linkId: 'nested-rg',
                item: [{ linkId: 'nested-text', answer: [{ valueString: 'a' }] }]
              },
              {
                linkId: 'nested-rg',
                item: [{ linkId: 'nested-text', answer: [{ valueString: 'b' }] }]
              },
              {
                linkId: 'nested-repeat-q',
                answer: [{ valueString: 'x' }, { valueString: 'y' }]
              }
            ]
          }
        ]
      });
    });
  });
});

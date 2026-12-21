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

import { describe, expect, test, beforeEach } from '@jest/globals';
import type { QuestionnaireItem, QuestionnaireResponseItem } from 'fhir/r4';
import {
  removeNoAnswerQrItem,
  createEmptyQrGroup,
  createEmptyQrItem,
  updateQrItemsInGroup
} from '../utils/qrItem';

// Mock the manageForm dependency
jest.mock('../utils/manageForm', () => ({
  qrItemHasItemsOrAnswer: jest.fn()
}));

import { qrItemHasItemsOrAnswer } from '../utils/manageForm';
const mockQrItemHasItemsOrAnswer = qrItemHasItemsOrAnswer as jest.MockedFunction<
  typeof qrItemHasItemsOrAnswer
>;

describe('removeNoAnswerQrItem', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should remove item with no answers', () => {
    const qrItem: QuestionnaireResponseItem = {
      linkId: 'item-1',
      text: 'Item 1'
      // No answer property
    };

    mockQrItemHasItemsOrAnswer.mockReturnValue(false);

    const result = removeNoAnswerQrItem(qrItem);
    expect(result).toBeUndefined();
  });

  it('should keep item with answers', () => {
    const qrItem: QuestionnaireResponseItem = {
      linkId: 'item-1',
      text: 'Item 1',
      answer: [{ valueString: 'test answer' }]
    };

    mockQrItemHasItemsOrAnswer.mockReturnValue(true);

    const result = removeNoAnswerQrItem(qrItem);
    expect(result).toEqual(qrItem);
  });

  it('should trim whitespace from valueString answers', () => {
    const qrItem: QuestionnaireResponseItem = {
      linkId: 'item-1',
      text: 'Item 1',
      answer: [{ valueString: '  test answer  ' }]
    };

    const result = removeNoAnswerQrItem(qrItem);
    expect(result?.answer?.[0].valueString).toBe('test answer');
  });

  it('should recursively clean nested items', () => {
    const qrItem: QuestionnaireResponseItem = {
      linkId: 'group-1',
      text: 'Group 1',
      item: [
        {
          linkId: 'item-1',
          text: 'Item 1',
          answer: [{ valueString: 'keep this' }]
        },
        {
          linkId: 'item-2',
          text: 'Item 2'
          // No answer - should be removed
        },
        {
          linkId: 'item-3',
          text: 'Item 3',
          answer: [{ valueString: '  trim this  ' }]
        }
      ]
    };

    // Mock return values for the hasItemsOrAnswer checks
    mockQrItemHasItemsOrAnswer
      .mockReturnValueOnce(true) // item-1 has answer
      .mockReturnValueOnce(false) // item-2 has no answer
      .mockReturnValueOnce(true); // item-3 has answer

    const result = removeNoAnswerQrItem(qrItem);

    expect(result?.item).toHaveLength(2);
    expect(result?.item?.[0].linkId).toBe('item-1');
    expect(result?.item?.[1].linkId).toBe('item-3');
    expect(result?.item?.[1].answer?.[0].valueString).toBe('trim this');
  });

  it('should return undefined if group has no items with answers', () => {
    const qrItem: QuestionnaireResponseItem = {
      linkId: 'group-1',
      text: 'Group 1',
      item: [
        {
          linkId: 'item-1',
          text: 'Item 1'
          // No answer
        },
        {
          linkId: 'item-2',
          text: 'Item 2'
          // No answer
        }
      ]
    };

    mockQrItemHasItemsOrAnswer.mockReturnValue(false);

    const result = removeNoAnswerQrItem(qrItem);
    expect(result).toBeUndefined();
  });

  it('should handle item with answer but no valueString', () => {
    const qrItem: QuestionnaireResponseItem = {
      linkId: 'item-1',
      text: 'Item 1',
      answer: [{ valueInteger: 42 }]
    };

    mockQrItemHasItemsOrAnswer.mockReturnValue(true);

    const result = removeNoAnswerQrItem(qrItem);
    expect(result).toEqual(qrItem);
  });

  it('should handle empty items array', () => {
    const qrItem: QuestionnaireResponseItem = {
      linkId: 'group-1',
      text: 'Group 1',
      item: []
    };

    const result = removeNoAnswerQrItem(qrItem);
    expect(result).toBeUndefined();
  });
});

describe('createEmptyQrGroup', () => {
  it('should create empty group with basic properties', () => {
    const qItem: QuestionnaireItem = {
      linkId: 'group-1',
      type: 'group',
      text: 'Test Group'
    };

    const result = createEmptyQrGroup(qItem);

    expect(result).toEqual({
      linkId: 'group-1',
      text: 'Test Group',
      item: []
    });
  });

  it('should create empty group without text if not provided', () => {
    const qItem: QuestionnaireItem = {
      linkId: 'group-1',
      type: 'group'
    };

    const result = createEmptyQrGroup(qItem);

    expect(result).toEqual({
      linkId: 'group-1',
      item: []
    });
  });
});

describe('createEmptyQrItem', () => {
  it('should create empty item for string type', () => {
    const qItem: QuestionnaireItem = {
      linkId: 'item-1',
      type: 'string',
      text: 'Test Item'
    };

    const result = createEmptyQrItem(qItem, undefined);

    expect(result).toEqual({
      linkId: 'item-1',
      text: 'Test Item'
    });
  });

  it('should create empty item without text if not provided', () => {
    const qItem: QuestionnaireItem = {
      linkId: 'item-1',
      type: 'integer'
    };

    const result = createEmptyQrItem(qItem, undefined);

    expect(result).toEqual({
      linkId: 'item-1'
    });
  });

  it('should handle repeat group items', () => {
    const qItem: QuestionnaireItem = {
      linkId: 'group-1',
      type: 'group',
      text: 'Repeat Group',
      repeats: true
    };

    const result = createEmptyQrItem(qItem, 'repeat-key-2');

    expect(result).toEqual({
      linkId: 'group-1',
      text: 'Repeat Group',
      answer: [{ id: 'repeat-key-2' }]
    });
  });
});

describe('updateQrItemsInGroup', () => {
  it('should add new item when group is empty', () => {
    const newQrItem: QuestionnaireResponseItem = {
      linkId: 'item-1',
      text: 'Item 1',
      answer: [{ valueString: 'new value' }]
    };

    const questionnaireResponseOrQrItem: QuestionnaireResponseItem = {
      linkId: 'group-1',
      text: 'Test Group',
      item: [] // Initialize with empty array
    };

    const qItemsIndexMap = { 'item-1': 0 };

    // Mock the dependency
    mockQrItemHasItemsOrAnswer.mockReturnValue(true);

    // Function modifies the input in place
    updateQrItemsInGroup(newQrItem, null, questionnaireResponseOrQrItem, qItemsIndexMap);

    expect(questionnaireResponseOrQrItem.item).toBeDefined();
    expect(questionnaireResponseOrQrItem.item).toHaveLength(1);
    expect(questionnaireResponseOrQrItem.item?.[0].linkId).toBe('item-1');
  });

  it('should handle null newQrItem', () => {
    const questionnaireResponseOrQrItem: QuestionnaireResponseItem = {
      linkId: 'group-1',
      text: 'Test Group',
      item: []
    };

    const qItemsIndexMap = {};

    // Function should handle null gracefully
    expect(() => {
      updateQrItemsInGroup(null, null, questionnaireResponseOrQrItem, qItemsIndexMap);
    }).not.toThrow();
  });

  it('should handle item not in index map', () => {
    const newQrItem: QuestionnaireResponseItem = {
      linkId: 'unknown-item',
      text: 'Unknown Item',
      answer: [{ valueString: 'value' }]
    };

    const questionnaireResponseOrQrItem: QuestionnaireResponseItem = {
      linkId: 'group-1',
      text: 'Test Group',
      item: []
    };

    const qItemsIndexMap = { 'item-1': 0 }; // Does not contain 'unknown-item'

    updateQrItemsInGroup(newQrItem, null, questionnaireResponseOrQrItem, qItemsIndexMap);

    // Should not add item since it's not in the index map
    expect(questionnaireResponseOrQrItem.item).toHaveLength(0);
  });

  it('should handle object with undefined items array gracefully', () => {
    const newQrItem: QuestionnaireResponseItem = {
      linkId: 'item-1',
      text: 'Item 1',
      answer: [{ valueString: 'value' }]
    };

    const questionnaireResponseOrQrItem: QuestionnaireResponseItem = {
      linkId: 'group-1',
      text: 'Test Group'
      // No item property initially
    };

    const qItemsIndexMap = { 'item-1': 0 };

    // Function should not throw when items array is undefined
    expect(() => {
      updateQrItemsInGroup(newQrItem, null, questionnaireResponseOrQrItem, qItemsIndexMap);
    }).not.toThrow();

    // The function has a limitation - it doesn't update the original object when item is undefined
    // This test documents the current behavior rather than the ideal behavior
    expect(questionnaireResponseOrQrItem.item).toBeUndefined();
  });

  it('should replace existing item with same linkId', () => {
    const existingItem: QuestionnaireResponseItem = {
      linkId: 'item-1',
      text: 'Original Item',
      answer: [{ valueString: 'old value' }]
    };

    const newQrItem: QuestionnaireResponseItem = {
      linkId: 'item-1',
      text: 'Updated Item',
      answer: [{ valueString: 'new value' }]
    };

    const questionnaireResponseOrQrItem: QuestionnaireResponseItem = {
      linkId: 'group-1',
      text: 'Test Group',
      item: [existingItem]
    };

    const qItemsIndexMap = { 'item-1': 0 };

    // Mock the dependency
    mockQrItemHasItemsOrAnswer.mockReturnValue(true);

    updateQrItemsInGroup(newQrItem, null, questionnaireResponseOrQrItem, qItemsIndexMap);

    expect(questionnaireResponseOrQrItem.item).toHaveLength(1);
    expect(questionnaireResponseOrQrItem.item?.[0].answer?.[0].valueString).toBe('new value');
  });

  it('should remove item with no answer when replacing', () => {
    const existingItem: QuestionnaireResponseItem = {
      linkId: 'item-1',
      text: 'Existing Item',
      answer: [{ valueString: 'value' }]
    };

    const newQrItem: QuestionnaireResponseItem = {
      linkId: 'item-1',
      text: 'Empty Item'
      // No answer or item property
    };

    const questionnaireResponseOrQrItem: QuestionnaireResponseItem = {
      linkId: 'group-1',
      text: 'Test Group',
      item: [existingItem]
    };

    const qItemsIndexMap = { 'item-1': 0 };

    // Mock the dependency - an item with no answer has no items or answers
    mockQrItemHasItemsOrAnswer.mockReturnValue(false);

    updateQrItemsInGroup(newQrItem, null, questionnaireResponseOrQrItem, qItemsIndexMap);

    // Item should be removed since it has no answer
    expect(questionnaireResponseOrQrItem.item).toHaveLength(0);
  });

  it('should remove existing item when replaced with an item containing only a stub answer', () => {
    const existingItem: QuestionnaireResponseItem = {
      linkId: 'item-1',
      text: 'Condition',
      answer: [{ id: 'someAnswerKey', valueCoding: { code: '195967001', display: 'Asthma' } }]
    };

    // Emitted by createEmptyQrItem(qItem, answerKey) when clearing a choice field
    const newQrItem: QuestionnaireResponseItem = {
      linkId: 'item-1',
      text: 'Condition',
      answer: [{ id: 'someAnswerKey' }]
    };

    const questionnaireResponseOrQrItem: QuestionnaireResponseItem = {
      linkId: 'group-1',
      text: 'Test Group',
      item: [existingItem]
    };

    const qItemsIndexMap = { 'item-1': 0 };

    // Mock the dependency - a stub answer with only an id has no items or answers
    mockQrItemHasItemsOrAnswer.mockReturnValue(false);

    updateQrItemsInGroup(newQrItem, null, questionnaireResponseOrQrItem, qItemsIndexMap);

    // Item should be removed instead of being replaced by the stub
    expect(questionnaireResponseOrQrItem.item).toHaveLength(0);
  });

  it('should not push stub-answer item into an empty group', () => {
    const newQrItem: QuestionnaireResponseItem = {
      linkId: 'item-1',
      text: 'Condition',
      answer: [{ id: 'someAnswerKey' }]
    };

    const questionnaireResponseOrQrItem: QuestionnaireResponseItem = {
      linkId: 'group-1',
      text: 'Test Group',
      item: []
    };

    const qItemsIndexMap = { 'item-1': 0 };

    // Mock the dependency - a stub answer with only an id has no items or answers
    mockQrItemHasItemsOrAnswer.mockReturnValue(false);

    updateQrItemsInGroup(newQrItem, null, questionnaireResponseOrQrItem, qItemsIndexMap);

    expect(questionnaireResponseOrQrItem.item).toHaveLength(0);
  });

  it('should not insert stub-answer item at its supposed position', () => {
    const existingItem2: QuestionnaireResponseItem = {
      linkId: 'item-2',
      text: 'Item 2',
      answer: [{ valueString: 'value2' }]
    };

    const newQrItem: QuestionnaireResponseItem = {
      linkId: 'item-1',
      text: 'Condition',
      answer: [{ id: 'someAnswerKey' }]
    };

    const questionnaireResponseOrQrItem: QuestionnaireResponseItem = {
      linkId: 'group-1',
      text: 'Test Group',
      item: [existingItem2]
    };

    const qItemsIndexMap = { 'item-1': 0, 'item-2': 1 };

    // Mock the dependency - a stub answer with only an id has no items or answers
    mockQrItemHasItemsOrAnswer.mockReturnValue(false);

    updateQrItemsInGroup(newQrItem, null, questionnaireResponseOrQrItem, qItemsIndexMap);

    expect(questionnaireResponseOrQrItem.item).toHaveLength(1);
    expect(questionnaireResponseOrQrItem.item?.[0].linkId).toBe('item-2');
  });

  it('should insert item at correct position based on index', () => {
    const existingItem1: QuestionnaireResponseItem = {
      linkId: 'item-1',
      text: 'Item 1',
      answer: [{ valueString: 'value1' }]
    };

    const existingItem3: QuestionnaireResponseItem = {
      linkId: 'item-3',
      text: 'Item 3',
      answer: [{ valueString: 'value3' }]
    };

    const newItem2: QuestionnaireResponseItem = {
      linkId: 'item-2',
      text: 'Item 2',
      answer: [{ valueString: 'value2' }]
    };

    const questionnaireResponseOrQrItem: QuestionnaireResponseItem = {
      linkId: 'group-1',
      text: 'Test Group',
      item: [existingItem1, existingItem3]
    };

    const qItemsIndexMap = { 'item-1': 0, 'item-2': 1, 'item-3': 2 };

    // Mock the dependency
    mockQrItemHasItemsOrAnswer.mockReturnValue(true);

    updateQrItemsInGroup(newItem2, null, questionnaireResponseOrQrItem, qItemsIndexMap);

    expect(questionnaireResponseOrQrItem.item).toHaveLength(3);
    expect(questionnaireResponseOrQrItem.item?.[1].linkId).toBe('item-2');
  });

  it('should add item at end when index is larger than existing', () => {
    const existingItem1: QuestionnaireResponseItem = {
      linkId: 'item-1',
      text: 'Item 1',
      answer: [{ valueString: 'value1' }]
    };

    const newItem3: QuestionnaireResponseItem = {
      linkId: 'item-3',
      text: 'Item 3',
      answer: [{ valueString: 'value3' }]
    };

    const questionnaireResponseOrQrItem: QuestionnaireResponseItem = {
      linkId: 'group-1',
      text: 'Test Group',
      item: [existingItem1]
    };

    const qItemsIndexMap = { 'item-1': 0, 'item-3': 2 };

    // Mock the dependency
    mockQrItemHasItemsOrAnswer.mockReturnValue(true);

    updateQrItemsInGroup(newItem3, null, questionnaireResponseOrQrItem, qItemsIndexMap);

    expect(questionnaireResponseOrQrItem.item).toHaveLength(2);
    expect(questionnaireResponseOrQrItem.item?.[1].linkId).toBe('item-3');
  });

  it('should not add item at end if qrItemHasItemsOrAnswer returns false', () => {
    const existingItem: QuestionnaireResponseItem = {
      linkId: 'item-1',
      text: 'Item 1',
      answer: [{ valueString: 'value1' }]
    };

    const newItem: QuestionnaireResponseItem = {
      linkId: 'item-3',
      text: 'Item 3'
      // No answer
    };

    const questionnaireResponseOrQrItem: QuestionnaireResponseItem = {
      linkId: 'group-1',
      text: 'Test Group',
      item: [existingItem]
    };

    const qItemsIndexMap = { 'item-1': 0, 'item-3': 2 };

    // Mock the dependency to return false for the new item
    mockQrItemHasItemsOrAnswer.mockReturnValue(false);

    updateQrItemsInGroup(newItem, null, questionnaireResponseOrQrItem, qItemsIndexMap);

    // Should not add the item since qrItemHasItemsOrAnswer returned false
    expect(questionnaireResponseOrQrItem.item).toHaveLength(1);
    expect(questionnaireResponseOrQrItem.item?.[0].linkId).toBe('item-1');
  });

  it('should handle repeat group updates', () => {
    const qrRepeatGroup = {
      linkId: 'repeat-group',
      qrItems: [
        {
          linkId: 'repeat-item-1',
          text: 'Repeat Item 1',
          answer: [{ valueString: 'value1' }]
        }
      ]
    };

    const questionnaireResponseOrQrItem: QuestionnaireResponseItem = {
      linkId: 'group-1',
      text: 'Test Group',
      item: []
    };

    const qItemsIndexMap = { 'repeat-group': 0 };

    updateQrItemsInGroup(null, qrRepeatGroup, questionnaireResponseOrQrItem, qItemsIndexMap);

    // Should add the repeat group items
    expect(questionnaireResponseOrQrItem.item).toHaveLength(1);
    expect(questionnaireResponseOrQrItem.item?.[0].linkId).toBe('repeat-item-1');
  });

  it('should add repeat group at end when index is larger than existing', () => {
    const existingItem: QuestionnaireResponseItem = {
      linkId: 'item-1',
      text: 'Item 1',
      answer: [{ valueString: 'value1' }]
    };

    const qrRepeatGroup = {
      linkId: 'repeat-group',
      qrItems: [
        {
          linkId: 'repeat-item-1',
          text: 'Repeat Item 1',
          answer: [{ valueString: 'repeat-value1' }]
        },
        {
          linkId: 'repeat-item-2',
          text: 'Repeat Item 2',
          answer: [{ valueString: 'repeat-value2' }]
        }
      ]
    };

    const questionnaireResponseOrQrItem: QuestionnaireResponseItem = {
      linkId: 'group-1',
      text: 'Test Group',
      item: [existingItem]
    };

    const qItemsIndexMap = { 'item-1': 0, 'repeat-group': 2 };

    updateQrItemsInGroup(null, qrRepeatGroup, questionnaireResponseOrQrItem, qItemsIndexMap);

    expect(questionnaireResponseOrQrItem.item).toHaveLength(3);
    expect(questionnaireResponseOrQrItem.item?.[1].linkId).toBe('repeat-item-1');
    expect(questionnaireResponseOrQrItem.item?.[2].linkId).toBe('repeat-item-2');
  });

  it('should replace existing repeat group items with same count', () => {
    // For repeat groups, items share the same linkId as the repeat group
    const existingRepeatItem1: QuestionnaireResponseItem = {
      linkId: 'repeat-group',
      text: 'Old Repeat Item 1',
      answer: [{ valueString: 'old-value1' }]
    };

    const existingRepeatItem2: QuestionnaireResponseItem = {
      linkId: 'repeat-group',
      text: 'Old Repeat Item 2',
      answer: [{ valueString: 'old-value2' }]
    };

    const qrRepeatGroup = {
      linkId: 'repeat-group',
      qrItems: [
        {
          linkId: 'repeat-group',
          text: 'New Repeat Item 1',
          answer: [{ valueString: 'new-value1' }]
        },
        {
          linkId: 'repeat-group',
          text: 'New Repeat Item 2',
          answer: [{ valueString: 'new-value2' }]
        }
      ]
    };

    const questionnaireResponseOrQrItem: QuestionnaireResponseItem = {
      linkId: 'group-1',
      text: 'Test Group',
      item: [existingRepeatItem1, existingRepeatItem2]
    };

    const qItemsIndexMap = { 'repeat-group': 0 };

    updateQrItemsInGroup(null, qrRepeatGroup, questionnaireResponseOrQrItem, qItemsIndexMap);

    expect(questionnaireResponseOrQrItem.item).toHaveLength(2);
    expect(questionnaireResponseOrQrItem.item?.[0].answer?.[0].valueString).toBe('new-value1');
    expect(questionnaireResponseOrQrItem.item?.[1].answer?.[0].valueString).toBe('new-value2');
  });

  it('should handle repeat group with more items than existing', () => {
    const existingRepeatItem1: QuestionnaireResponseItem = {
      linkId: 'repeat-group',
      text: 'Existing Repeat Item 1',
      answer: [{ valueString: 'existing-value1' }]
    };

    const qrRepeatGroup = {
      linkId: 'repeat-group',
      qrItems: [
        {
          linkId: 'repeat-group',
          text: 'New Repeat Item 1',
          answer: [{ valueString: 'new-value1' }]
        },
        {
          linkId: 'repeat-group',
          text: 'New Repeat Item 2',
          answer: [{ valueString: 'new-value2' }]
        },
        {
          linkId: 'repeat-group',
          text: 'New Repeat Item 3',
          answer: [{ valueString: 'new-value3' }]
        }
      ]
    };

    const questionnaireResponseOrQrItem: QuestionnaireResponseItem = {
      linkId: 'group-1',
      text: 'Test Group',
      item: [existingRepeatItem1]
    };

    const qItemsIndexMap = { 'repeat-group': 0 };

    updateQrItemsInGroup(null, qrRepeatGroup, questionnaireResponseOrQrItem, qItemsIndexMap);

    expect(questionnaireResponseOrQrItem.item).toHaveLength(3);
    expect(questionnaireResponseOrQrItem.item?.[0].answer?.[0].valueString).toBe('new-value1');
    expect(questionnaireResponseOrQrItem.item?.[1].answer?.[0].valueString).toBe('new-value2');
    expect(questionnaireResponseOrQrItem.item?.[2].answer?.[0].valueString).toBe('new-value3');
  });

  it('should handle repeat group with fewer items than existing', () => {
    const existingRepeatItem1: QuestionnaireResponseItem = {
      linkId: 'repeat-group',
      text: 'Existing Repeat Item 1',
      answer: [{ valueString: 'existing-value1' }]
    };

    const existingRepeatItem2: QuestionnaireResponseItem = {
      linkId: 'repeat-group',
      text: 'Existing Repeat Item 2',
      answer: [{ valueString: 'existing-value2' }]
    };

    const existingRepeatItem3: QuestionnaireResponseItem = {
      linkId: 'repeat-group',
      text: 'Existing Repeat Item 3',
      answer: [{ valueString: 'existing-value3' }]
    };

    const qrRepeatGroup = {
      linkId: 'repeat-group',
      qrItems: [
        {
          linkId: 'repeat-group',
          text: 'New Repeat Item 1',
          answer: [{ valueString: 'new-value1' }]
        }
      ]
    };

    const questionnaireResponseOrQrItem: QuestionnaireResponseItem = {
      linkId: 'group-1',
      text: 'Test Group',
      item: [existingRepeatItem1, existingRepeatItem2, existingRepeatItem3]
    };

    const qItemsIndexMap = { 'repeat-group': 0 };

    updateQrItemsInGroup(null, qrRepeatGroup, questionnaireResponseOrQrItem, qItemsIndexMap);

    // Reducing from 3 to 1 leaves only the new item (previously the third existing item was left behind)
    expect(questionnaireResponseOrQrItem.item).toHaveLength(1);
    expect(questionnaireResponseOrQrItem.item?.[0].answer?.[0].valueString).toBe('new-value1');
  });

  it('should insert repeat group at correct position based on index', () => {
    const existingItem1: QuestionnaireResponseItem = {
      linkId: 'item-1',
      text: 'Item 1',
      answer: [{ valueString: 'value1' }]
    };

    const existingItem3: QuestionnaireResponseItem = {
      linkId: 'item-3',
      text: 'Item 3',
      answer: [{ valueString: 'value3' }]
    };

    const qrRepeatGroup = {
      linkId: 'repeat-group',
      qrItems: [
        {
          linkId: 'repeat-item-1',
          text: 'Repeat Item 1',
          answer: [{ valueString: 'repeat-value1' }]
        },
        {
          linkId: 'repeat-item-2',
          text: 'Repeat Item 2',
          answer: [{ valueString: 'repeat-value2' }]
        }
      ]
    };

    const questionnaireResponseOrQrItem: QuestionnaireResponseItem = {
      linkId: 'group-1',
      text: 'Test Group',
      item: [existingItem1, existingItem3]
    };

    const qItemsIndexMap = { 'item-1': 0, 'repeat-group': 1, 'item-3': 2 };

    updateQrItemsInGroup(null, qrRepeatGroup, questionnaireResponseOrQrItem, qItemsIndexMap);

    expect(questionnaireResponseOrQrItem.item).toHaveLength(4);
    expect(questionnaireResponseOrQrItem.item?.[0].linkId).toBe('item-1');
    expect(questionnaireResponseOrQrItem.item?.[1].linkId).toBe('repeat-item-1');
    expect(questionnaireResponseOrQrItem.item?.[2].linkId).toBe('repeat-item-2');
    expect(questionnaireResponseOrQrItem.item?.[3].linkId).toBe('item-3');
  });

  it('should handle repeat group not in index map', () => {
    const existingItem: QuestionnaireResponseItem = {
      linkId: 'item-1',
      text: 'Item 1',
      answer: [{ valueString: 'value1' }]
    };

    const qrRepeatGroup = {
      linkId: 'unknown-repeat-group',
      qrItems: [
        {
          linkId: 'unknown-repeat-item',
          text: 'Unknown Repeat Item',
          answer: [{ valueString: 'unknown-value' }]
        }
      ]
    };

    const questionnaireResponseOrQrItem: QuestionnaireResponseItem = {
      linkId: 'group-1',
      text: 'Test Group',
      item: [existingItem]
    };

    const qItemsIndexMap = { 'item-1': 0 }; // Does not contain 'unknown-repeat-group'

    updateQrItemsInGroup(null, qrRepeatGroup, questionnaireResponseOrQrItem, qItemsIndexMap);

    // Should not add repeat group items since linkId is not in index map
    expect(questionnaireResponseOrQrItem.item).toHaveLength(1);
    expect(questionnaireResponseOrQrItem.item?.[0].linkId).toBe('item-1');
  });
});

describe('updateQrItemsInGroup - replacing a block of repeat group instances', () => {
  const qItemsIndexMap = { before: 0, 'repeat-group': 1, after: 2 };

  const instance = (value: string): QuestionnaireResponseItem => ({
    linkId: 'repeat-group',
    item: [{ linkId: 'note', answer: [{ valueString: value }] }]
  });

  function buildGroup(instanceValues: string[]): QuestionnaireResponseItem {
    return {
      linkId: 'group',
      item: [
        { linkId: 'before', answer: [{ valueString: 'b' }] },
        ...instanceValues.map(instance),
        { linkId: 'after', answer: [{ valueString: 'a' }] }
      ]
    };
  }

  // e.g. ['before:b', 'repeat-group:1', 'after:a']
  function summarise(group: QuestionnaireResponseItem): string[] {
    return (group.item ?? []).map(
      (item) =>
        `${item.linkId}:${item.answer?.[0]?.valueString ?? item.item?.[0]?.answer?.[0]?.valueString}`
    );
  }

  it.each([
    ['removes every instance', ['1', '2', '3'], [], ['before:b', 'after:a']],
    [
      'shrinks by more than one instance',
      ['1', '2', '3'],
      ['1'],
      ['before:b', 'repeat-group:1', 'after:a']
    ],
    [
      'shrinks by one instance',
      ['1', '2', '3'],
      ['1', '3'],
      ['before:b', 'repeat-group:1', 'repeat-group:3', 'after:a']
    ],
    [
      'replaces the same number of instances',
      ['1', '2'],
      ['x', 'y'],
      ['before:b', 'repeat-group:x', 'repeat-group:y', 'after:a']
    ],
    [
      'grows by more than one instance',
      ['1'],
      ['1', '2', '3'],
      ['before:b', 'repeat-group:1', 'repeat-group:2', 'repeat-group:3', 'after:a']
    ]
  ])('%s without touching sibling items', (_, existing, updated, expected) => {
    const group = buildGroup(existing);

    updateQrItemsInGroup(
      null,
      { linkId: 'repeat-group', qrItems: updated.map(instance) },
      group,
      qItemsIndexMap
    );

    expect(summarise(group)).toEqual(expected);
  });

  it('removes every instance when the repeat group is the last item', () => {
    const group: QuestionnaireResponseItem = {
      linkId: 'group',
      item: [{ linkId: 'before', answer: [{ valueString: 'b' }] }, instance('1'), instance('2')]
    };

    updateQrItemsInGroup(null, { linkId: 'repeat-group', qrItems: [] }, group, qItemsIndexMap);

    expect(summarise(group)).toEqual(['before:b']);
  });
});

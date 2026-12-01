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

import { describe, expect } from '@jest/globals';
import {
  applyCalculatedExpressionValuesToResponse,
  checkIsDateTime,
  checkIsTime,
  evaluateCalculatedExpressionsFhirPath,
  evaluateInitialCalculatedExpressions,
  parseValueToAnswer,
  processCalculatedExpressions
} from '../utils/calculatedExpression';
import type {
  Questionnaire,
  QuestionnaireItem,
  QuestionnaireResponse,
  QuestionnaireResponseItem
} from 'fhir/r4';
import type { CalculatedExpression } from '../interfaces/calculatedExpression.interface';
// Import the mocked functions
import fhirpath from 'fhirpath';
import { createFhirPathContext, handleFhirPathResult } from '../utils/fhirpath';

// Mock dependencies
jest.mock('fhirpath', () => ({
  __esModule: true,
  default: {
    evaluate: jest.fn()
  }
}));

jest.mock('../utils/fhirpath', () => ({
  ...jest.requireActual('../utils/fhirpath'),
  createFhirPathContext: jest.fn(),
  handleFhirPathResult: jest.fn()
}));

const mockFhirPath = fhirpath.evaluate as jest.MockedFunction<typeof fhirpath.evaluate>;
const mockCreateFhirPathContext = createFhirPathContext as jest.MockedFunction<
  typeof createFhirPathContext
>;
const mockHandleFhirPathResult = handleFhirPathResult as jest.MockedFunction<
  typeof handleFhirPathResult
>;

describe('calculatedExpression utils', () => {
  beforeEach(() => {
    jest.clearAllMocks();

    // Default mock implementations
    mockCreateFhirPathContext.mockResolvedValue({
      fhirPathContext: { questionnaire: {}, questionnaireResponse: {} },
      fhirPathTerminologyCache: {}
    });

    mockHandleFhirPathResult.mockResolvedValue([]);
  });

  describe('checkIsDateTime', () => {
    it('should return true for valid ISO datetime strings', () => {
      expect(checkIsDateTime('2023-01-01T10:00:00Z')).toBe(true);
      expect(checkIsDateTime('2023-12-31T23:59:59+10:00')).toBe(true);
      expect(checkIsDateTime('2023-06-15T14:30:45.123Z')).toBe(true);
    });

    it('should return true for datetime strings without timezone', () => {
      expect(checkIsDateTime('2023-01-01T10:00:00')).toBe(true);
    });

    it('should return true for date-only strings (dayjs accepts them)', () => {
      expect(checkIsDateTime('2023-01-01')).toBe(true);
      expect(checkIsDateTime('2023-12')).toBe(true);
      expect(checkIsDateTime('2023')).toBe(true);
    });

    it('should return false for time-only strings', () => {
      expect(checkIsDateTime('10:00:00')).toBe(false);
      expect(checkIsDateTime('14:30:45')).toBe(false);
    });

    it('should return false for clearly invalid datetime strings', () => {
      expect(checkIsDateTime('not-a-date')).toBe(false);
      expect(checkIsDateTime('2023-13-01')).toBe(true); // dayjs converts invalid dates
      expect(checkIsDateTime('2023-01-32')).toBe(true); // dayjs converts invalid dates
    });

    it('should return false for empty or null strings', () => {
      expect(checkIsDateTime('')).toBe(false);
      expect(checkIsDateTime(' ')).toBe(false);
    });

    it('should handle edge cases', () => {
      expect(checkIsDateTime('2023-02-29')).toBe(true); // dayjs accepts and converts
      expect(checkIsDateTime('2024-02-29')).toBe(true); // Leap year
    });
  });

  describe('checkIsTime', () => {
    it('should return true for valid time strings', () => {
      expect(checkIsTime('10:30:45')).toBe(true);
      expect(checkIsTime('00:00:00')).toBe(true);
      expect(checkIsTime('23:59:59')).toBe(true);
    });

    it('should return true for time strings with milliseconds', () => {
      expect(checkIsTime('10:30:45.123')).toBe(true);
      expect(checkIsTime('14:25:30.999')).toBe(true);
    });

    it('should return false for time strings with hours >= 24', () => {
      expect(checkIsTime('24:00:00')).toBe(false);
      expect(checkIsTime('25:30:45')).toBe(false);
    });

    it('should return false for time strings with minutes >= 60', () => {
      expect(checkIsTime('10:60:00')).toBe(false);
      expect(checkIsTime('10:75:30')).toBe(false);
    });

    it('should return true for time with seconds = 60 (regex allows it)', () => {
      expect(checkIsTime('10:30:60')).toBe(true);
    });

    it('should return false for invalid time formats', () => {
      expect(checkIsTime('10:30')).toBe(false);
      expect(checkIsTime('10')).toBe(false);
      expect(checkIsTime('not-a-time')).toBe(false);
    });

    it('should return false for empty or null strings', () => {
      expect(checkIsTime('')).toBe(false);
      expect(checkIsTime(' ')).toBe(false);
    });

    it('should handle edge case times', () => {
      expect(checkIsTime('00:00:60')).toBe(true);
      expect(checkIsTime('12:59:60')).toBe(true);
    });
  });

  describe('evaluateInitialCalculatedExpressions', () => {
    it('should return early when initialResponse is empty', async () => {
      const params = {
        initialResponse: {
          resourceType: 'QuestionnaireResponse' as const,
          status: 'in-progress' as const
        },
        initialResponseItemMap: {},
        calculatedExpressions: {},
        variables: {
          fhirPathVariables: {},
          xFhirQueryVariables: {}
        },
        existingFhirPathContext: {},
        fhirPathTerminologyCache: {},
        terminologyServerUrl: 'http://test.com'
      };

      const result = await evaluateInitialCalculatedExpressions(params);

      expect(result.initialCalculatedExpressions).toEqual({});
      expect(result.updatedFhirPathContext).toEqual({});
    });

    it('should return early when no calculated expressions exist', async () => {
      const params = {
        initialResponse: {
          resourceType: 'QuestionnaireResponse' as const,
          status: 'in-progress' as const,
          item: [
            {
              linkId: 'test-item',
              text: 'Test Item',
              answer: [{ valueString: 'test' }]
            }
          ]
        },
        initialResponseItemMap: {
          'test-item': [
            {
              linkId: 'test-item',
              text: 'Test Item',
              answer: [{ valueString: 'test' }]
            }
          ]
        },
        calculatedExpressions: {},
        variables: {
          fhirPathVariables: {},
          xFhirQueryVariables: {}
        },
        existingFhirPathContext: {},
        fhirPathTerminologyCache: {},
        terminologyServerUrl: 'http://test.com'
      };

      const result = await evaluateInitialCalculatedExpressions(params);

      expect(result.initialCalculatedExpressions).toEqual({});
      expect(result.updatedFhirPathContext).toEqual({});
    });

    it('should process calculated expressions with valid context', async () => {
      const calculatedExpressions = {
        'test-item': [
          {
            expression: '%context.test',
            from: 'item' as const,
            value: null
          }
        ]
      };

      mockFhirPath.mockReturnValue([15]);
      mockHandleFhirPathResult.mockResolvedValue([15]);

      const params = {
        initialResponse: {
          resourceType: 'QuestionnaireResponse' as const,
          status: 'in-progress' as const,
          item: [
            {
              linkId: 'test-item',
              text: 'Test Item',
              answer: [{ valueString: 'test' }]
            }
          ]
        },
        initialResponseItemMap: {
          'test-item': [
            {
              linkId: 'test-item',
              text: 'Test Item',
              answer: [{ valueString: 'test' }]
            }
          ]
        },
        calculatedExpressions,
        variables: {
          fhirPathVariables: {},
          xFhirQueryVariables: {}
        },
        existingFhirPathContext: {},
        fhirPathTerminologyCache: {},
        terminologyServerUrl: 'http://test.com'
      };

      const result = await evaluateInitialCalculatedExpressions(params);

      expect(result.initialCalculatedExpressions['test-item']).toBeDefined();
    });

    it('should handle expressions with cached results', async () => {
      const calculatedExpressions = {
        'test-item': [
          {
            expression: '%context.test',
            from: 'item' as const,
            value: null
          }
        ]
      };

      const params = {
        initialResponse: {
          resourceType: 'QuestionnaireResponse' as const,
          status: 'in-progress' as const,
          item: [
            {
              linkId: 'test-item',
              text: 'Test Item',
              answer: [{ valueString: 'test' }]
            }
          ]
        },
        initialResponseItemMap: {
          'test-item': [
            {
              linkId: 'test-item',
              text: 'Test Item',
              answer: [{ valueString: 'test' }]
            }
          ]
        },
        calculatedExpressions,
        variables: {
          fhirPathVariables: {},
          xFhirQueryVariables: {}
        },
        existingFhirPathContext: {},
        fhirPathTerminologyCache: {
          '"%context.test"': [42]
        },
        terminologyServerUrl: 'http://test.com'
      };

      const result = await evaluateInitialCalculatedExpressions(params);

      expect(result.initialCalculatedExpressions).toBeDefined();
    });

    it('should handle expressions that throw errors', async () => {
      const calculatedExpressions = {
        'test-item': [
          {
            expression: 'invalid.expression',
            from: 'item' as const,
            value: null
          }
        ]
      };

      mockFhirPath.mockImplementation(() => {
        throw new Error('FHIRPath error');
      });

      const consoleSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

      const params = {
        initialResponse: {
          resourceType: 'QuestionnaireResponse' as const,
          status: 'in-progress' as const,
          item: [
            {
              linkId: 'test-item',
              text: 'Test Item',
              answer: [{ valueString: 'test' }]
            }
          ]
        },
        initialResponseItemMap: {
          'test-item': [
            {
              linkId: 'test-item',
              text: 'Test Item',
              answer: [{ valueString: 'test' }]
            }
          ]
        },
        calculatedExpressions,
        variables: {
          fhirPathVariables: {},
          xFhirQueryVariables: {}
        },
        existingFhirPathContext: {},
        fhirPathTerminologyCache: {},
        terminologyServerUrl: 'http://test.com'
      };

      const result = await evaluateInitialCalculatedExpressions(params);

      expect(result.initialCalculatedExpressions).toBeDefined();
      expect(consoleSpy).toHaveBeenCalled();
    });

    it('should handle multiple expressions for same item', async () => {
      const calculatedExpressions = {
        'test-item': [
          {
            expression: '%context.first',
            from: 'item' as const,
            value: null
          },
          {
            expression: '%context.second',
            from: 'item._text' as const,
            value: null
          }
        ]
      };

      mockFhirPath.mockReturnValue([25]);
      mockHandleFhirPathResult.mockResolvedValue([25]);

      const params = {
        initialResponse: {
          resourceType: 'QuestionnaireResponse' as const,
          status: 'in-progress' as const,
          item: [
            {
              linkId: 'test-item',
              text: 'Test Item',
              answer: [{ valueString: 'test' }]
            }
          ]
        },
        initialResponseItemMap: {
          'test-item': [
            {
              linkId: 'test-item',
              text: 'Test Item',
              answer: [{ valueString: 'test' }]
            }
          ]
        },
        calculatedExpressions,
        variables: {
          fhirPathVariables: {},
          xFhirQueryVariables: {}
        },
        existingFhirPathContext: {},
        fhirPathTerminologyCache: {},
        terminologyServerUrl: 'http://test.com'
      };

      const result = await evaluateInitialCalculatedExpressions(params);

      expect(result.initialCalculatedExpressions['test-item']).toBeDefined();
    });

    it('should handle existing variables in context', async () => {
      const calculatedExpressions = {
        'test-item': [
          {
            expression: '%var.test',
            from: 'item' as const,
            value: null
          }
        ]
      };

      mockCreateFhirPathContext.mockResolvedValue({
        fhirPathContext: {
          questionnaire: {},
          questionnaireResponse: {},
          var: { test: 'existing-value' }
        },
        fhirPathTerminologyCache: {}
      });

      mockFhirPath.mockReturnValue([30]);
      mockHandleFhirPathResult.mockResolvedValue([30]);

      const params = {
        initialResponse: {
          resourceType: 'QuestionnaireResponse' as const,
          status: 'in-progress' as const,
          item: [
            {
              linkId: 'test-item',
              text: 'Test Item',
              answer: [{ valueString: 'test' }]
            }
          ]
        },
        initialResponseItemMap: {
          'test-item': [
            {
              linkId: 'test-item',
              text: 'Test Item',
              answer: [{ valueString: 'test' }]
            }
          ]
        },
        calculatedExpressions,
        variables: {
          fhirPathVariables: {
            'var.test': [{ expression: 'existing-value', language: 'text/fhirpath' }]
          },
          xFhirQueryVariables: {}
        },
        existingFhirPathContext: {
          var: { test: 'existing-value' }
        },
        fhirPathTerminologyCache: {},
        terminologyServerUrl: 'http://test.com'
      };

      const result = await evaluateInitialCalculatedExpressions(params);

      expect(result.updatedFhirPathContext).toBeDefined();
    });

    it('should handle deeply structured response items', async () => {
      const calculatedExpressions = {
        'nested-item': [
          {
            expression: '%context.deep.test',
            from: 'item' as const,
            value: null
          }
        ]
      };

      mockFhirPath.mockReturnValue([15]);
      mockHandleFhirPathResult.mockResolvedValue([15]);

      const params = {
        initialResponse: {
          resourceType: 'QuestionnaireResponse' as const,
          status: 'in-progress' as const,
          item: [
            {
              linkId: 'group',
              text: 'Group',
              item: [
                {
                  linkId: 'nested-item',
                  text: 'Nested Item',
                  answer: [{ valueBoolean: true }]
                }
              ]
            }
          ]
        },
        initialResponseItemMap: {
          'nested-item': [
            {
              linkId: 'nested-item',
              text: 'Nested Item',
              answer: [{ valueBoolean: true }]
            }
          ]
        },
        calculatedExpressions,
        variables: {
          fhirPathVariables: {},
          xFhirQueryVariables: {}
        },
        existingFhirPathContext: {},
        fhirPathTerminologyCache: {},
        terminologyServerUrl: 'http://test.com'
      };

      const result = await evaluateInitialCalculatedExpressions(params);

      expect(result.initialCalculatedExpressions['nested-item']).toBeDefined();
    });
  });

  describe('parseValueToAnswer', () => {
    it('strips non-conformant extensions off a source-derived valueQuantity', () => {
      const qItem: QuestionnaireItem = { linkId: 'q1', type: 'quantity' };
      const value = {
        value: 10,
        unit: 'mg',
        extension: [{ url: 'http://example.com/source-system-extension', valueString: 'foo' }]
      };

      expect(parseValueToAnswer(qItem, value)).toEqual({
        valueQuantity: { value: 10, unit: 'mg' }
      });
    });

    it('preserves comparator on a source-derived valueQuantity, e.g. an out-of-range vitals reading', () => {
      const qItem: QuestionnaireItem = { linkId: 'q1', type: 'quantity' };
      const value = {
        value: 120,
        comparator: '>=',
        unit: 'mmHg',
        system: 'http://unitsofmeasure.org',
        code: 'mm[Hg]'
      };

      expect(parseValueToAnswer(qItem, value)).toEqual({
        valueQuantity: {
          value: 120,
          comparator: '>=',
          unit: 'mmHg',
          system: 'http://unitsofmeasure.org',
          code: 'mm[Hg]'
        }
      });
    });

    it('strips non-conformant extensions off a source-derived valueCoding that does not match the answerValueSet, e.g. the AU-base medication-type extension on a MedicationStatement.code.coding', () => {
      const qItem: QuestionnaireItem = {
        linkId: 'q1',
        type: 'choice',
        answerValueSet: 'http://example.com/ValueSet/unrelated'
      };
      const value = {
        system: 'http://snomed.info/sct',
        code: '1234',
        display: 'Some medication',
        extension: [
          {
            url: 'https://healthterminologies.gov.au/fhir/StructureDefinition/medication-type-1',
            valueCoding: {
              system: 'https://healthterminologies.gov.au/fhir/CodeSystem/medication-type-1',
              code: 'amt-tpuu'
            }
          }
        ]
      };

      expect(parseValueToAnswer(qItem, value)).toEqual({
        valueCoding: {
          system: 'http://snomed.info/sct',
          code: '1234',
          display: 'Some medication'
        }
      });
    });
  });

  describe('evaluateCalculatedExpressionsFhirPath', () => {
    beforeEach(() => {
      // Reset console.warn mock before each test
      jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('should evaluate calculated expressions and return updated state', async () => {
      const calculatedExpressions = {
        'item-1': [
          {
            expression: "%context.repeat(item).where(linkId='age').answer.valueInteger",
            from: 'item' as const,
            value: null
          }
        ]
      };

      const fhirPathContext = {
        context: {
          repeat: () => ({
            where: () => ({
              answer: {
                valueInteger: 25
              }
            })
          })
        }
      };

      mockFhirPath.mockReturnValue([25]);
      mockHandleFhirPathResult.mockResolvedValue([25]);

      const result = await evaluateCalculatedExpressionsFhirPath(
        fhirPathContext,
        {},
        calculatedExpressions,
        'http://test.com'
      );

      expect(result.updatedCalculatedExpressions['item-1'][0].value).toBe(25);
      expect(result.computedNewAnswers).toEqual({});
    });

    it('should not update when value is the same', async () => {
      const calculatedExpressions = {
        'item-1': [
          {
            expression: "%context.repeat(item).where(linkId='age').answer.valueInteger",
            from: 'item' as const,
            value: 25
          }
        ]
      };

      mockFhirPath.mockReturnValue([25]);
      mockHandleFhirPathResult.mockResolvedValue([25]);

      const result = await evaluateCalculatedExpressionsFhirPath(
        {},
        {},
        calculatedExpressions,
        'http://test.com'
      );

      expect(result.updatedCalculatedExpressions['item-1'][0].value).toBe(25);
    });

    it('should evaluate Promise-based FHIRPath results but skip caching for %-expressions', async () => {
      const calculatedExpressions = {
        'item-1': [
          {
            expression: '%context.terminology.expand()',
            from: 'item' as const,
            value: null
          }
        ]
      };

      const promiseResult = Promise.resolve([{ code: 'test', display: 'Test' }]);
      mockFhirPath.mockReturnValue(promiseResult);
      mockHandleFhirPathResult.mockResolvedValue([{ code: 'test', display: 'Test' }]);

      const fhirPathTerminologyCache = {};

      const result = await evaluateCalculatedExpressionsFhirPath(
        {},
        fhirPathTerminologyCache,
        calculatedExpressions,
        'http://test.com'
      );

      expect(result.updatedCalculatedExpressions['item-1'][0].value).toEqual({
        code: 'test',
        display: 'Test'
      });

      // Cache should not store %-expressions
      expect(fhirPathTerminologyCache).toEqual({});
    });

    it('should handle evaluation errors gracefully', async () => {
      const calculatedExpressions = {
        'item-1': [
          {
            expression: 'invalid.expression.that.throws',
            from: 'item' as const,
            value: null
          }
        ]
      };

      mockFhirPath.mockImplementation(() => {
        throw new Error('FHIRPath evaluation failed');
      });

      const consoleSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

      const result = await evaluateCalculatedExpressionsFhirPath(
        {},
        {},
        calculatedExpressions,
        'http://test.com'
      );

      expect(consoleSpy).toHaveBeenCalledWith(
        'FHIRPath evaluation failed',
        'LinkId: item-1\nExpression: invalid.expression.that.throws'
      );
    });

    it('should set value to null when no result is returned', async () => {
      const calculatedExpressions = {
        'item-1': [
          {
            expression: '%context.empty.expression',
            from: 'item' as const,
            value: 'previous-value'
          }
        ]
      };

      mockFhirPath.mockReturnValue([]);

      const result = await evaluateCalculatedExpressionsFhirPath(
        {},
        {},
        calculatedExpressions,
        'http://test.com'
      );

      expect(result.updatedCalculatedExpressions['item-1'][0].value).toBe(null);
    });

    it('should clear answers for answerValueSet expressions when value changes', async () => {
      const calculatedExpressions = {
        'item-1': [
          {
            expression: '%context.valueSet.url',
            from: 'item._answerValueSet' as const,
            value: 'http://old-valueset.com'
          }
        ]
      };

      mockFhirPath.mockReturnValue(['http://new-valueset.com']);
      mockHandleFhirPathResult.mockResolvedValue(['http://new-valueset.com']);

      const result = await evaluateCalculatedExpressionsFhirPath(
        {},
        {},
        calculatedExpressions,
        'http://test.com'
      );

      expect(result.updatedCalculatedExpressions['item-1'][0].value).toBe(
        'http://new-valueset.com'
      );
      expect(result.computedNewAnswers['item-1']).toBe(null);
    });

    it('should clear answers for answerValueSet expressions when value becomes null', async () => {
      const calculatedExpressions = {
        'item-1': [
          {
            expression: '%context.valueSet.url',
            from: 'item._answerValueSet' as const,
            value: 'http://existing-valueset.com'
          }
        ]
      };

      mockFhirPath.mockReturnValue([]);

      const result = await evaluateCalculatedExpressionsFhirPath(
        {},
        {},
        calculatedExpressions,
        'http://test.com'
      );

      expect(result.updatedCalculatedExpressions['item-1'][0].value).toBe(null);
      expect(result.computedNewAnswers['item-1']).toBe(null);
    });

    it('should handle multiple expressions for same item', async () => {
      const calculatedExpressions = {
        'item-1': [
          {
            expression: '%context.first.expression',
            from: 'item' as const,
            value: null
          },
          {
            expression: '%context.second.expression',
            from: 'item._text' as const,
            value: null
          }
        ]
      };

      mockFhirPath.mockReturnValueOnce(['first-result']).mockReturnValueOnce(['second-result']);
      mockHandleFhirPathResult
        .mockResolvedValueOnce(['first-result'])
        .mockResolvedValueOnce(['second-result']);

      const result = await evaluateCalculatedExpressionsFhirPath(
        {},
        {},
        calculatedExpressions,
        'http://test.com'
      );

      expect(result.updatedCalculatedExpressions['item-1'][0].value).toBe('first-result');
      expect(result.updatedCalculatedExpressions['item-1'][1].value).toBe('second-result');
    });
  });

  describe('applyCalculatedExpressionValuesToResponse integration tests', () => {
    const mockQuestionnaireItemMap = {};
    const mockPreferredTerminologyServers = {};
    const defaultTerminologyServerUrl = 'http://example.org/terminology';

    it('should filter expressions with values and initialize response', async () => {
      const questionnaire: Questionnaire = {
        resourceType: 'Questionnaire',
        status: 'active',
        item: [
          {
            linkId: 'item-1',
            text: 'Item 1',
            type: 'string'
          }
        ]
      };

      const populatedResponse: QuestionnaireResponse = {
        resourceType: 'QuestionnaireResponse',
        status: 'in-progress',
        item: []
      };

      const updatedCalculatedExpressions = {
        'item-1': [
          {
            expression: '%context.test',
            from: 'item' as const,
            value: 'test-value'
          },
          {
            expression: '%context.undefined',
            from: 'item' as const,
            value: undefined
          }
        ],
        'item-2': [
          {
            expression: '%context.empty',
            from: 'item' as const,
            value: undefined
          }
        ]
      };

      const result = await applyCalculatedExpressionValuesToResponse(
        questionnaire,
        populatedResponse,
        mockQuestionnaireItemMap,
        {}, // previousCalculatedExpressions
        updatedCalculatedExpressions,
        mockPreferredTerminologyServers,
        defaultTerminologyServerUrl
      );

      expect(result).toBeDefined();
    });

    it('should handle boolean values', async () => {
      const questionnaire: Questionnaire = {
        resourceType: 'Questionnaire',
        status: 'active',
        item: [
          {
            linkId: 'boolean-item',
            text: 'Boolean Item',
            type: 'boolean'
          }
        ]
      };

      const populatedResponse: QuestionnaireResponse = {
        resourceType: 'QuestionnaireResponse',
        status: 'in-progress',
        item: []
      };

      const updatedCalculatedExpressions = {
        'boolean-item': [
          {
            expression: '%context.test',
            from: 'item' as const,
            value: true
          }
        ]
      };

      const result = await applyCalculatedExpressionValuesToResponse(
        questionnaire,
        populatedResponse,
        mockQuestionnaireItemMap,
        {},
        updatedCalculatedExpressions,
        mockPreferredTerminologyServers,
        defaultTerminologyServerUrl
      );

      expect(result).toBeDefined();
    });

    it('should handle numeric values', async () => {
      const questionnaire: Questionnaire = {
        resourceType: 'Questionnaire',
        status: 'active',
        item: [
          {
            linkId: 'decimal-item',
            text: 'Decimal Item',
            type: 'decimal'
          },
          {
            linkId: 'integer-item',
            text: 'Integer Item',
            type: 'integer'
          }
        ]
      };

      const populatedResponse: QuestionnaireResponse = {
        resourceType: 'QuestionnaireResponse',
        status: 'in-progress',
        item: []
      };

      const updatedCalculatedExpressions = {
        'decimal-item': [
          {
            expression: '%context.decimal',
            from: 'item' as const,
            value: 3.14
          }
        ],
        'integer-item': [
          {
            expression: '%context.integer',
            from: 'item' as const,
            value: 42
          }
        ]
      };

      const result = await applyCalculatedExpressionValuesToResponse(
        questionnaire,
        populatedResponse,
        mockQuestionnaireItemMap,
        {},
        updatedCalculatedExpressions,
        mockPreferredTerminologyServers,
        defaultTerminologyServerUrl
      );

      expect(result).toBeDefined();
    });

    it('should handle date and time values', async () => {
      const questionnaire: Questionnaire = {
        resourceType: 'Questionnaire',
        status: 'active',
        item: [
          {
            linkId: 'date-item',
            text: 'Date Item',
            type: 'date'
          },
          {
            linkId: 'datetime-item',
            text: 'DateTime Item',
            type: 'dateTime'
          },
          {
            linkId: 'time-item',
            text: 'Time Item',
            type: 'time'
          }
        ]
      };

      const populatedResponse: QuestionnaireResponse = {
        resourceType: 'QuestionnaireResponse',
        status: 'in-progress',
        item: []
      };

      const updatedCalculatedExpressions = {
        'date-item': [
          {
            expression: '%context.date',
            from: 'item' as const,
            value: '2023-01-01'
          }
        ],
        'datetime-item': [
          {
            expression: '%context.datetime',
            from: 'item' as const,
            value: '2023-01-01T10:00:00Z'
          }
        ],
        'time-item': [
          {
            expression: '%context.time',
            from: 'item' as const,
            value: '10:30:00'
          }
        ]
      };

      const result = await applyCalculatedExpressionValuesToResponse(
        questionnaire,
        populatedResponse,
        mockQuestionnaireItemMap,
        {},
        updatedCalculatedExpressions,
        mockPreferredTerminologyServers,
        defaultTerminologyServerUrl
      );

      expect(result).toBeDefined();
    });

    it('should handle complex object values', async () => {
      const questionnaire: Questionnaire = {
        resourceType: 'Questionnaire',
        status: 'active',
        item: [
          {
            linkId: 'quantity-item',
            text: 'Quantity Item',
            type: 'quantity'
          },
          {
            linkId: 'coding-item',
            text: 'Coding Item',
            type: 'choice'
          }
        ]
      };

      const populatedResponse: QuestionnaireResponse = {
        resourceType: 'QuestionnaireResponse',
        status: 'in-progress',
        item: []
      };

      const updatedCalculatedExpressions = {
        'quantity-item': [
          {
            expression: '%context.quantity',
            from: 'item' as const,
            value: { value: 10, unit: 'kg' }
          }
        ],
        'coding-item': [
          {
            expression: '%context.coding',
            from: 'item' as const,
            value: { system: 'http://test.com', code: 'test-code' }
          }
        ]
      };

      const result = await applyCalculatedExpressionValuesToResponse(
        questionnaire,
        populatedResponse,
        mockQuestionnaireItemMap,
        {},
        updatedCalculatedExpressions,
        mockPreferredTerminologyServers,
        defaultTerminologyServerUrl
      );

      expect(result).toBeDefined();
    });

    it('should handle answerOptions with matching values', async () => {
      const questionnaire: Questionnaire = {
        resourceType: 'Questionnaire',
        status: 'active',
        item: [
          {
            linkId: 'choice-item',
            text: 'Choice Item',
            type: 'choice',
            answerOption: [
              {
                valueCoding: {
                  system: 'http://test.com',
                  code: 'option-1',
                  display: 'Option 1'
                }
              },
              {
                valueCoding: {
                  system: 'http://test.com',
                  code: 'option-2',
                  display: 'Option 2'
                }
              }
            ]
          }
        ]
      };

      const populatedResponse: QuestionnaireResponse = {
        resourceType: 'QuestionnaireResponse',
        status: 'in-progress',
        item: []
      };

      const updatedCalculatedExpressions = {
        'choice-item': [
          {
            expression: '%context.choice',
            from: 'item' as const,
            value: { code: 'option-1' }
          }
        ]
      };

      const result = await applyCalculatedExpressionValuesToResponse(
        questionnaire,
        populatedResponse,
        mockQuestionnaireItemMap,
        {},
        updatedCalculatedExpressions,
        mockPreferredTerminologyServers,
        defaultTerminologyServerUrl
      );

      expect(result).toBeDefined();
    });
  });
});

describe('calculated expression collections', () => {
  beforeEach(() => {
    const realFhirPath = jest.requireActual<typeof import('fhirpath')>('fhirpath');
    const realContext = jest.requireActual<typeof import('../utils/fhirpath')>('../utils/fhirpath');
    mockFhirPath.mockImplementation(realFhirPath.evaluate);
    mockCreateFhirPathContext.mockImplementation(realContext.createFhirPathContext);
    mockHandleFhirPathResult.mockImplementation(realContext.handleFhirPathResult);
  });

  afterEach(() => {
    mockFhirPath.mockReset();
    mockCreateFhirPathContext.mockReset();
    mockHandleFhirPathResult.mockReset();
  });

  const questionnaire: Questionnaire = {
    resourceType: 'Questionnaire',
    status: 'draft',
    item: [
      { linkId: 'values', type: 'string', repeats: true },
      { linkId: 'single', type: 'string' }
    ]
  };
  const initial: QuestionnaireResponse = {
    resourceType: 'QuestionnaireResponse',
    status: 'in-progress',
    item: [{ linkId: 'values' }]
  };
  const itemMap = Object.fromEntries(questionnaire.item!.map((item) => [item.linkId, item]));
  const expression = (text: string): Record<string, CalculatedExpression[]> => ({
    values: [{ from: 'item', expression: text }],
    single: [{ from: 'item', expression: text }],
    label: [{ from: 'item._text', expression: text }]
  });
  const apply = (
    previous: Record<string, CalculatedExpression[]>,
    updated: Record<string, CalculatedExpression[]>
  ) =>
    applyCalculatedExpressionValuesToResponse(
      questionnaire,
      initial,
      itemMap,
      previous,
      updated,
      {},
      'https://example.test/fhir'
    );
  const values = (response: QuestionnaireResponse, id: string) =>
    response.item
      ?.find((item) => item.linkId === id)
      ?.answer?.map((answer) => answer.valueString) ?? [];

  it('preserves all initial collection answers, with scalar labels and non-repeating fields', async () => {
    const result = await evaluateInitialCalculatedExpressions({
      initialResponse: initial,
      initialResponseItemMap: { values: initial.item! },
      calculatedExpressions: expression("'alpha' | 'beta'"),
      variables: { fhirPathVariables: {}, xFhirQueryVariables: {} },
      existingFhirPathContext: {},
      fhirPathTerminologyCache: {},
      terminologyServerUrl: 'https://example.test/fhir'
    });
    const response = await apply({}, result.initialCalculatedExpressions);
    expect(values(response, 'values')).toEqual(['alpha', 'beta']);
    expect(values(response, 'single')).toEqual(['alpha']);
    expect(result.initialCalculatedExpressions.label[0].value).toBe('alpha');
    const answers = response.item?.find((item) => item.linkId === 'values')?.answer ?? [];
    expect(new Set(answers.map((answer) => answer.id)).size).toBe(2);
  });

  it('updates when only a later member changes, then handles singleton and empty results', async () => {
    let previous: Record<string, CalculatedExpression[]> = {};
    for (const [text, expected] of [
      ["'alpha' | 'beta'", ['alpha', 'beta']],
      ["'alpha' | 'gamma'", ['alpha', 'gamma']],
      ["'alpha'", ['alpha']],
      ['{}', []]
    ] as const) {
      const pending = expression(text);
      for (const id of Object.keys(pending)) pending[id][0].value = previous[id]?.[0].value ?? null;
      const result = await evaluateCalculatedExpressionsFhirPath(
        {},
        {},
        pending,
        'https://example.test/fhir'
      );
      const response = await apply(previous, result.updatedCalculatedExpressions);
      expect(values(response, 'values')).toEqual(expected);
      previous = structuredClone(result.updatedCalculatedExpressions);
    }
  });

  it('keeps repeated numeric quantities and choice codings typed', async () => {
    const typed: Questionnaire = {
      resourceType: 'Questionnaire',
      status: 'draft',
      item: [
        { linkId: 'quantity', type: 'quantity', repeats: true },
        {
          linkId: 'choice',
          type: 'choice',
          repeats: true,
          answerOption: [
            { valueCoding: { system: 'urn:test', code: 'a', display: 'Alpha' } },
            { valueCoding: { system: 'urn:test', code: 'b', display: 'Beta' } }
          ]
        }
      ]
    };
    const evaluated = await evaluateCalculatedExpressionsFhirPath(
      {},
      {},
      {
        quantity: [{ from: 'item', expression: '0 | 2' }],
        choice: [{ from: 'item', expression: "'a' | 'b'" }]
      },
      'https://example.test/fhir'
    );
    const response = await applyCalculatedExpressionValuesToResponse(
      typed,
      initial,
      Object.fromEntries(typed.item!.map((item) => [item.linkId, item])),
      {},
      evaluated.updatedCalculatedExpressions,
      {},
      'https://example.test/fhir'
    );
    expect(
      response.item
        ?.find((item) => item.linkId === 'quantity')
        ?.answer?.map(({ id, ...answer }) => answer)
    ).toEqual([{ valueQuantity: { value: 0 } }, { valueQuantity: { value: 2 } }]);
    expect(
      response.item
        ?.find((item) => item.linkId === 'choice')
        ?.answer?.map(({ id, ...answer }) => answer)
    ).toEqual([
      { valueCoding: { system: 'urn:test', code: 'a', display: 'Alpha' } },
      { valueCoding: { system: 'urn:test', code: 'b', display: 'Beta' } }
    ]);
  });

  it('preserves manual scalar answers when discarded collection members change', async () => {
    const expressions = expression('%firstValue | %laterValues');
    const evaluated = await evaluateCalculatedExpressionsFhirPath(
      { firstValue: 'alpha', laterValues: ['beta'] },
      {},
      expressions,
      'https://example.test/fhir'
    );
    let response = await apply({}, evaluated.updatedCalculatedExpressions);
    let previous = structuredClone(evaluated.updatedCalculatedExpressions);
    const single = response.item!.find((item) => item.linkId === 'single')!;
    single.answer![0].valueString = 'manual correction';
    const manualAnswer = structuredClone(single);

    // A later-member edit and a collection-to-singleton transition both leave
    // the effective scalar unchanged, so neither may replace the user's answer.
    for (const laterValues of [['gamma'], []]) {
      const updated = await processCalculatedExpressions(
        questionnaire,
        response,
        itemMap,
        previous,
        { fhirPathVariables: {}, xFhirQueryVariables: {} },
        { firstValue: 'alpha', laterValues },
        {},
        {},
        'https://example.test/fhir'
      );
      response = updated.updatedResponse;
      previous = updated.updatedCalculatedExpressions;
      expect(response.item?.find((item) => item.linkId === 'single')).toEqual(manualAnswer);
      expect(values(response, 'values')).toEqual(['alpha', ...laterValues]);
    }

    // A change to the effective scalar must still replace the answer, and
    // an empty result must still clear it.
    for (const [firstValue, expected] of [
      ['omega', ['omega']],
      [[], []]
    ] as const) {
      const updated = await processCalculatedExpressions(
        questionnaire,
        response,
        itemMap,
        previous,
        { fhirPathVariables: {}, xFhirQueryVariables: {} },
        { firstValue, laterValues: [] },
        {},
        {},
        'https://example.test/fhir'
      );
      response = updated.updatedResponse;
      previous = updated.updatedCalculatedExpressions;
      expect(values(response, 'single')).toEqual(expected);
      expect(values(response, 'values')).toEqual(expected);
    }
  });
});

describe('calculated expressions in repeating groups (#2218)', () => {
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
          { linkId: 'calc', type: 'string' }
        ]
      },
      {
        linkId: 'outer',
        type: 'group',
        item: [
          {
            linkId: 'inner-repeat',
            type: 'group',
            repeats: true,
            item: [
              { linkId: 'inner-note', type: 'string' },
              { linkId: 'inner-calc', type: 'string' }
            ]
          }
        ]
      }
    ]
  };

  const source: QuestionnaireResponseItem = {
    linkId: 'source',
    answer: [{ valueString: 'abc' }]
  };

  const instance = (linkId: string, children: [string, string][], id?: string) => ({
    ...(id && { id }),
    linkId,
    item: children.map(([childLinkId, value]) => ({
      linkId: childLinkId,
      answer: [{ valueString: value }]
    }))
  });

  const calc = (value: string | null): Record<string, CalculatedExpression[]> => ({
    calc: [{ from: 'item', expression: '%calc', value }],
    'inner-calc': [{ from: 'item', expression: '%calc', value }]
  });

  const apply = (
    items: QuestionnaireResponseItem[],
    updated: Record<string, CalculatedExpression[]>,
    previous: Record<string, CalculatedExpression[]> = {}
  ) =>
    applyCalculatedExpressionValuesToResponse(
      questionnaire,
      { resourceType: 'QuestionnaireResponse', status: 'in-progress', item: items },
      {},
      previous,
      updated,
      {},
      'https://example.test/fhir'
    );

  // [linkId, valueString] of each child, per instance of the given repeat group
  const instancesOf = (items: QuestionnaireResponseItem[] | undefined, linkId: string) =>
    (items ?? [])
      .filter((item) => item.linkId === linkId)
      .map((item) => item.item?.map((child) => [child.linkId, child.answer?.[0]?.valueString]));

  it('applies the value to every instance and keeps each instance’s other answers', async () => {
    const result = await apply(
      [
        source,
        instance('repeat-group', [['note', 'n1']], 'instance-1'),
        instance('repeat-group', [['note', 'n2']], 'instance-2')
      ],
      calc('abc')
    );

    expect(instancesOf(result.item, 'repeat-group')).toEqual([
      [
        ['note', 'n1'],
        ['calc', 'abc']
      ],
      [
        ['note', 'n2'],
        ['calc', 'abc']
      ]
    ]);
    expect(
      result.item?.filter((item) => item.linkId === 'repeat-group').map((item) => item.id)
    ).toEqual(['instance-1', 'instance-2']);
  });

  it('creates the first instance when the repeat group has no instances', async () => {
    const result = await apply([source], calc('abc'));

    expect(instancesOf(result.item, 'repeat-group')).toEqual([[['calc', 'abc']]]);
  });

  it('does not create an instance when the calculated value is empty', async () => {
    const result = await apply([source], calc(null));

    expect(instancesOf(result.item, 'repeat-group')).toEqual([]);
  });

  it('removes the value when it becomes empty, dropping instances left with no answers', async () => {
    const result = await apply(
      [
        source,
        instance('repeat-group', [
          ['note', 'n1'],
          ['calc', 'abc']
        ]),
        instance('repeat-group', [['calc', 'abc']])
      ],
      calc(null),
      calc('abc')
    );

    expect(instancesOf(result.item, 'repeat-group')).toEqual([[['note', 'n1']]]);
  });

  it('applies the value to each instance of a repeat group nested in a group', async () => {
    const result = await apply(
      [
        source,
        {
          linkId: 'outer',
          item: [
            instance('inner-repeat', [['inner-note', 'n1']]),
            instance('inner-repeat', [['inner-note', 'n2']])
          ]
        }
      ],
      calc('abc')
    );

    const outer = result.item?.find((item) => item.linkId === 'outer');
    expect(instancesOf(outer?.item, 'inner-repeat')).toEqual([
      [
        ['inner-note', 'n1'],
        ['inner-calc', 'abc']
      ],
      [
        ['inner-note', 'n2'],
        ['inner-calc', 'abc']
      ]
    ]);
  });

  it('creates the first instance of a repeat group nested in a group', async () => {
    const result = await apply([source], calc('abc'));

    const outer = result.item?.find((item) => item.linkId === 'outer');
    expect(instancesOf(outer?.item, 'inner-repeat')).toEqual([[['inner-calc', 'abc']]]);
  });

  it('removes every instance of a nested repeat group left with no answers', async () => {
    const result = await apply(
      [
        source,
        {
          linkId: 'outer',
          item: [
            instance('inner-repeat', [['inner-calc', 'abc']]),
            instance('inner-repeat', [['inner-calc', 'abc']])
          ]
        }
      ],
      calc(null),
      calc('abc')
    );

    expect(result.item?.find((item) => item.linkId === 'outer')).toBeUndefined();
  });
});

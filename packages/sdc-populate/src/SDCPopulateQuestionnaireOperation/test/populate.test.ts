import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';
import type { Bundle, OperationOutcome, Patient, QuestionnaireResponse } from 'fhir/r4';
import { patRepop } from '../../test-data-shared/patRepop';
import { bundleObsBodyHeight } from '../../test-data-shared/CalculatedExpressionBMICalculatorPrepop/bundleObsBodyHeight';
import { bundleObsBodyWeight } from '../../test-data-shared/CalculatedExpressionBMICalculatorPrepop/bundleObsBodyWeight';
import { QRCalculatedExpressionBMICalculatorPrepop } from '../../test-data-shared/CalculatedExpressionBMICalculatorPrepop/QRCalculatedExpressionBMICalculatorPrepop';
import { Base64 } from 'js-base64';
import type { InputParameters, OutputParameters } from '../interfaces';
import { populate } from '../utils';
import { createFhirPathContext } from '../utils/createFhirPathContext';
import { inputParamsCalculatedExpressionBMICalculatorPrepop } from '../../test-data-shared/CalculatedExpressionBMICalculatorPrepop/inputParamsCalculatedExpressionBMICalculatorPrepop';
import { FhirPathContextAboriginalTorresStraitIslanderHealthCheck } from '../../test-data-shared/AboriginalTorresStraitIslanderHealthCheck/fhirPathContextAboriginalTorresStraitIslanderHealthCheck';
import { inputParamsAboriginalTorresStraitIslanderHealthCheck } from '../../test-data-shared/AboriginalTorresStraitIslanderHealthCheck/inputParamsAboriginalTorresStraitIslanderHealthCheck';
import { QRAboriginalTorresStraitIslanderHealthCheck } from '../../test-data-shared/AboriginalTorresStraitIslanderHealthCheck/QRAboriginalTorresStraitIslanderHealthCheck';
import { resolveLookupPromises } from '../utils/resolveLookupPromises';
import { resolvedLookupAboriginalTorresStraitIslanderHealthCheck } from '../../test-data-shared/AboriginalTorresStraitIslanderHealthCheck/resolvedLookupAboriginalTorresStraitIslanderHealthCheck';

// Mock createFhirPathContext function
jest.mock('../utils/createFhirPathContext', () => {
  const actual = jest.requireActual('../utils/createFhirPathContext');
  return {
    ...(actual as object),
    createFhirPathContext: jest.fn() // only createReferenceContextTuple is mocked
  };
});

// Mock resolveLookupPromises function
jest.mock('../utils/resolveLookupPromises');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockFetchResourceCallback = jest.fn() as any;
const mockFetchResourceCallbackConfig = {
  sourceServerUrl: 'https://example.com/fhir'
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockTerminologyCallback = jest.fn() as any;
const mockTerminologyCallbackConfig = {
  terminologyServerUrl: 'https://example.com/terminology/fhir'
};

// Launch context resources
const mockPatient: Patient = patRepop;

const SDC_INITIAL_EXPR =
  'http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-initialExpression';
const SDC_ITEM_POP_CTX =
  'http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-itemPopulationContext';

// Minimal questionnaire with a repeat group whose children use toString() on a context variable.
// This pattern previously caused false-positive issues when 2+ resources were in the collection.
const qRepeatGroupWithToString = {
  resourceType: 'Questionnaire',
  id: 'repeat-group-tostring-test',
  status: 'active',
  item: [
    {
      linkId: 'conditions-group',
      type: 'group',
      repeats: true,
      extension: [
        {
          url: SDC_ITEM_POP_CTX,
          valueExpression: {
            name: 'ConditionRepeat',
            language: 'text/fhirpath',
            expression: '%ConditionInput.entry.resource'
          }
        }
      ],
      item: [
        {
          linkId: 'condition-onset',
          type: 'date',
          extension: [
            {
              url: SDC_INITIAL_EXPR,
              valueExpression: {
                language: 'text/fhirpath',
                expression:
                  '%ConditionRepeat.onset.ofType(dateTime).toString().substring(0,10).toDate()'
              }
            }
          ]
        }
      ]
    }
  ]
};

describe('populate', () => {
  beforeAll(() => {
    jest.useFakeTimers(); // or 'legacy' depending on your Jest version
    jest.setSystemTime(new Date('2025-08-07T07:38:03.107Z'));
  });

  afterAll(() => {
    jest.useRealTimers();
  });

  it('Populate CalculatedExpressionBMICalculatorPrepop', async () => {
    // Pre-pop resources
    const mockObsBodyHeight: Bundle = bundleObsBodyHeight;
    const mockObsBodyWeight: Bundle = bundleObsBodyWeight;

    // Input parameters
    const inputParameters: InputParameters = inputParamsCalculatedExpressionBMICalculatorPrepop;

    // Outputs
    const mockResponse: QuestionnaireResponse = QRCalculatedExpressionBMICalculatorPrepop;
    const mockContext = {
      resource: {
        resourceType: 'QuestionnaireResponse',
        status: 'in-progress'
      },
      rootResource: {
        resourceType: 'QuestionnaireResponse',
        status: 'in-progress'
      },
      patient: mockPatient,
      ObsBodyHeight: mockObsBodyHeight,
      ObsBodyWeight: mockObsBodyWeight,
      height: [],
      weight: []
    };
    const mockContextBase64 = Base64.encode(JSON.stringify(mockContext));

    const mockOutputParameters: OutputParameters = {
      resourceType: 'Parameters',
      parameter: [
        {
          name: 'response',
          resource: mockResponse
        },
        {
          name: 'contextResult-custom',
          valueAttachment: {
            contentType: 'application/json',
            data: mockContextBase64
          }
        }
      ]
    };

    (createFhirPathContext as jest.Mock).mockImplementation(async () => mockContext);

    const result = await populate(
      inputParameters,
      mockFetchResourceCallback,
      mockFetchResourceCallbackConfig,
      mockTerminologyCallback,
      mockTerminologyCallbackConfig
    );

    const resultAsOutputParameters = result as OutputParameters;
    expect(resultAsOutputParameters.resourceType).toBe('Parameters');
    expect(resultAsOutputParameters).toStrictEqual(mockOutputParameters);
  });

  it('Populate AboriginalTorresStraitIslanderHealthCheck', async () => {
    // Input parameters
    const inputParameters: InputParameters = inputParamsAboriginalTorresStraitIslanderHealthCheck;

    // Outputs
    const mockResponse: QuestionnaireResponse = QRAboriginalTorresStraitIslanderHealthCheck;
    const mockContext: Record<string, any> =
      FhirPathContextAboriginalTorresStraitIslanderHealthCheck;

    (createFhirPathContext as jest.Mock).mockImplementation(async () => mockContext);
    (resolveLookupPromises as jest.Mock).mockImplementation(
      async () => resolvedLookupAboriginalTorresStraitIslanderHealthCheck
    );

    const result = await populate(
      inputParameters,
      mockFetchResourceCallback,
      mockFetchResourceCallbackConfig,
      mockTerminologyCallback,
      mockTerminologyCallbackConfig
    );

    const resultAsOutputParameters = result as OutputParameters;
    expect(resultAsOutputParameters.resourceType).toBe('Parameters');

    const resultResponse = resultAsOutputParameters.parameter.find(
      (param) => param.name === 'response'
    )?.resource as QuestionnaireResponse;
    expect(resultResponse).toStrictEqual(mockResponse);

    const resultContext = resultAsOutputParameters.parameter.find(
      (param) => param.name === 'contextResult-custom'
    )?.valueAttachment?.data as string;
    const decodedResultContext = JSON.parse(Base64.decode(resultContext));
    expect(decodedResultContext).toStrictEqual(mockContext);
  });
});

describe('populate - repeat group with toString()', () => {
  it('should populate 2 repeat instances without issues when 2 resources are in the collection', async () => {
    const mockContext = {
      resource: { resourceType: 'QuestionnaireResponse', status: 'in-progress' },
      rootResource: { resourceType: 'QuestionnaireResponse', status: 'in-progress' },
      patient: { resourceType: 'Patient', id: 'test-patient' },
      ConditionInput: {
        resourceType: 'Bundle',
        type: 'searchset',
        entry: [
          { resource: { resourceType: 'Condition', id: 'cond-1', onsetDateTime: '2023-06-15' } },
          { resource: { resourceType: 'Condition', id: 'cond-2', onsetDateTime: '2022-03-20' } }
        ]
      }
    };

    (createFhirPathContext as jest.Mock).mockImplementation(async () => mockContext);
    (resolveLookupPromises as jest.Mock).mockImplementation(async () => ({}));

    const inputParameters: InputParameters = {
      resourceType: 'Parameters',
      parameter: [
        { name: 'questionnaire', resource: qRepeatGroupWithToString as any },
        { name: 'subject', valueReference: { type: 'Patient', reference: 'Patient/test-patient' } }
      ]
    };

    const result = await populate(
      inputParameters,
      mockFetchResourceCallback,
      mockFetchResourceCallbackConfig,
      mockTerminologyCallback,
      mockTerminologyCallbackConfig
    );

    const resultAsOutputParameters = result as OutputParameters;
    expect(resultAsOutputParameters.resourceType).toBe('Parameters');

    // No issues should be reported — before the fix, toString() on a multi-item collection
    // triggered a false-positive OperationOutcomeIssue warning
    const issuesParam = resultAsOutputParameters.parameter.find((p) => p.name === 'issues');
    expect(issuesParam).toBeUndefined();

    // Both conditions should appear as separate repeat group instances
    const response = resultAsOutputParameters.parameter.find((p) => p.name === 'response')
      ?.resource as QuestionnaireResponse;
    expect(response).toBeDefined();

    const repeatInstances = response.item?.filter((item) => item.linkId === 'conditions-group');
    expect(repeatInstances).toHaveLength(2);

    for (const instance of repeatInstances!) {
      const onsetItem = instance.item?.find((item) => item.linkId === 'condition-onset');
      expect(onsetItem).toBeDefined();
      expect(onsetItem?.answer?.length).toBeGreaterThan(0);
    }
  });
});

// Minimal questionnaire with a NON-repeating group that has itemPopulationContext.
// Children's initialExpressions must be evaluated globally (not per-instance via repeat group
// logic). The child expression uses a simple flat property (.id) to isolate this behaviour.
const qNonRepeatGroupSimple = {
  resourceType: 'Questionnaire',
  id: 'non-repeat-ipc-simple-test',
  status: 'active',
  item: [
    {
      linkId: 'patient-group',
      type: 'group',
      extension: [
        {
          url: SDC_ITEM_POP_CTX,
          valueExpression: {
            name: 'PatientCtx',
            language: 'text/fhirpath',
            expression: '%PatientBundle.entry.resource'
          }
        }
      ],
      item: [
        {
          linkId: 'patient-id',
          type: 'string',
          extension: [
            {
              url: SDC_INITIAL_EXPR,
              valueExpression: {
                language: 'text/fhirpath',
                expression: '%PatientCtx.id'
              }
            }
          ]
        }
      ]
    }
  ]
};

describe('populate - non-repeating itemPopulationContext children evaluated globally', () => {
  it('populates a child item whose initialExpression uses a simple property of the context variable', async () => {
    const mockContext = {
      resource: { resourceType: 'QuestionnaireResponse', status: 'in-progress' },
      rootResource: { resourceType: 'QuestionnaireResponse', status: 'in-progress' },
      patient: { resourceType: 'Patient', id: 'test-patient' },
      PatientBundle: {
        resourceType: 'Bundle',
        type: 'searchset',
        entry: [{ resource: { resourceType: 'Patient', id: 'test-patient-123' } }]
      }
    };

    (createFhirPathContext as jest.Mock).mockImplementation(async () => mockContext);
    (resolveLookupPromises as jest.Mock).mockImplementation(async () => ({}));

    const inputParameters: InputParameters = {
      resourceType: 'Parameters',
      parameter: [
        { name: 'questionnaire', resource: qNonRepeatGroupSimple as any },
        { name: 'subject', valueReference: { type: 'Patient', reference: 'Patient/test-patient' } }
      ]
    };

    const result = await populate(
      inputParameters,
      mockFetchResourceCallback,
      mockFetchResourceCallbackConfig,
      mockTerminologyCallback,
      mockTerminologyCallbackConfig
    );

    const response = (result as OutputParameters).parameter.find((p) => p.name === 'response')
      ?.resource as QuestionnaireResponse;

    const patientIdItem = response.item
      ?.find((i) => i.linkId === 'patient-group')
      ?.item?.find((i) => i.linkId === 'patient-id');

    expect(patientIdItem?.answer?.[0]?.valueString).toBe('test-patient-123');
  });
});

// Minimal questionnaire with an open-choice item and a choice item, both with answerOptions
// and initialExpressions that resolve to a Coding NOT present in the answerOptions.
// Open-choice must keep the answer (arbitrary values are allowed), choice must filter it out.
const qOpenChoicePrefill = {
  resourceType: 'Questionnaire',
  id: 'open-choice-prefill-test',
  status: 'active',
  item: [
    {
      linkId: 'dx-open-choice',
      type: 'open-choice',
      answerOption: [
        {
          valueCoding: {
            system: 'http://hl7.org/fhir/sid/icd-10-cm',
            code: 'E11.9',
            display: 'Type 2 diabetes mellitus without complications'
          }
        }
      ],
      extension: [
        {
          url: SDC_INITIAL_EXPR,
          valueExpression: {
            language: 'text/fhirpath',
            expression: '%ConditionBundle.entry.resource.code.coding.first()'
          }
        }
      ]
    },
    {
      linkId: 'dx-choice',
      type: 'choice',
      answerOption: [
        {
          valueCoding: {
            system: 'http://hl7.org/fhir/sid/icd-10-cm',
            code: 'E11.9',
            display: 'Type 2 diabetes mellitus without complications'
          }
        }
      ],
      extension: [
        {
          url: SDC_INITIAL_EXPR,
          valueExpression: {
            language: 'text/fhirpath',
            expression: '%ConditionBundle.entry.resource.code.coding.first()'
          }
        }
      ]
    }
  ]
};

describe('populate - open-choice answers outside answerOptions', () => {
  it('keeps a coding answer outside answerOptions for open-choice, filters it for choice', async () => {
    const mockContext = {
      resource: { resourceType: 'QuestionnaireResponse', status: 'in-progress' },
      rootResource: { resourceType: 'QuestionnaireResponse', status: 'in-progress' },
      patient: { resourceType: 'Patient', id: 'test-patient' },
      ConditionBundle: {
        resourceType: 'Bundle',
        type: 'searchset',
        entry: [
          {
            resource: {
              resourceType: 'Condition',
              id: 'cond-copd',
              code: {
                coding: [
                  {
                    system: 'http://hl7.org/fhir/sid/icd-10-cm',
                    code: 'J44.9',
                    display: 'Chronic obstructive pulmonary disease, unspecified'
                  }
                ]
              }
            }
          }
        ]
      }
    };

    (createFhirPathContext as jest.Mock).mockImplementation(async () => mockContext);
    (resolveLookupPromises as jest.Mock).mockImplementation(async () => ({}));

    const inputParameters: InputParameters = {
      resourceType: 'Parameters',
      parameter: [
        { name: 'questionnaire', resource: qOpenChoicePrefill as any },
        { name: 'subject', valueReference: { type: 'Patient', reference: 'Patient/test-patient' } }
      ]
    };

    const result = await populate(
      inputParameters,
      mockFetchResourceCallback,
      mockFetchResourceCallbackConfig,
      mockTerminologyCallback,
      mockTerminologyCallbackConfig
    );

    const response = (result as OutputParameters).parameter.find((p) => p.name === 'response')
      ?.resource as QuestionnaireResponse;

    // Open-choice: the answer survives even though it is not in answerOptions
    const openChoiceItem = response.item?.find((i) => i.linkId === 'dx-open-choice');
    expect(openChoiceItem?.answer?.[0]?.valueCoding).toMatchObject({
      system: 'http://hl7.org/fhir/sid/icd-10-cm',
      code: 'J44.9'
    });

    // Choice: the non-matching answer is filtered out
    const choiceItem = response.item?.find((i) => i.linkId === 'dx-choice');
    expect(choiceItem?.answer).toBeUndefined();
  });
});

const SNOMED = 'http://snomed.info/sct';

// answerOption.initialSelected is the only way to give an answerOption item a default: R4 que-11
// forbids item.initial alongside answerOption.
const qInitialSelected = {
  resourceType: 'Questionnaire',
  id: 'initial-selected-test',
  status: 'active',
  item: [
    {
      linkId: 'patient-id',
      type: 'string',
      text: 'Patient id',
      extension: [
        {
          url: SDC_INITIAL_EXPR,
          valueExpression: { language: 'text/fhirpath', expression: '%patient.id' }
        }
      ]
    },
    {
      linkId: 'vaccinated',
      type: 'choice',
      text: 'Vaccinated?',
      answerOption: [
        { valueCoding: { system: SNOMED, code: '373066001', display: 'Yes' } },
        { valueCoding: { system: SNOMED, code: '373067005', display: 'No' } },
        {
          valueCoding: { system: SNOMED, code: '261665006', display: 'Unknown' },
          initialSelected: true
        }
      ]
    },
    {
      linkId: 'colours',
      type: 'choice',
      text: 'Colours',
      repeats: true,
      answerOption: [
        { valueString: 'red', initialSelected: true },
        { valueString: 'green' },
        { valueString: 'blue', initialSelected: true }
      ]
    },
    {
      linkId: 'smoker',
      type: 'choice',
      text: 'Smoker?',
      answerOption: [
        { valueCoding: { system: SNOMED, code: '373066001', display: 'Yes' } },
        {
          valueCoding: { system: SNOMED, code: '373067005', display: 'No' },
          initialSelected: true
        }
      ],
      item: [{ linkId: 'smoker-details', type: 'string', text: 'Details' }]
    },
    {
      linkId: 'recorded-status',
      type: 'choice',
      text: 'Recorded status',
      extension: [
        {
          url: SDC_INITIAL_EXPR,
          valueExpression: {
            language: 'text/fhirpath',
            expression: "%patient.active.iif($this, 'active', 'inactive')"
          }
        }
      ],
      answerOption: [{ valueString: 'active' }, { valueString: 'inactive', initialSelected: true }]
    },
    {
      linkId: 'no-default',
      type: 'choice',
      text: 'No default',
      answerOption: [{ valueString: 'a' }, { valueString: 'b' }]
    }
  ]
};

describe('populate - answerOption.initialSelected', () => {
  it('answers items from their initialSelected answerOptions, unless an initialExpression gives a value', async () => {
    const mockContext = {
      resource: { resourceType: 'QuestionnaireResponse', status: 'in-progress' },
      rootResource: { resourceType: 'QuestionnaireResponse', status: 'in-progress' },
      patient: { resourceType: 'Patient', id: 'test-patient', active: true }
    };

    (createFhirPathContext as jest.Mock).mockImplementation(async () => mockContext);
    (resolveLookupPromises as jest.Mock).mockImplementation(async () => ({}));

    const inputParameters: InputParameters = {
      resourceType: 'Parameters',
      parameter: [
        { name: 'questionnaire', resource: qInitialSelected as any },
        { name: 'subject', valueReference: { type: 'Patient', reference: 'Patient/test-patient' } }
      ]
    };

    const result = await populate(
      inputParameters,
      mockFetchResourceCallback,
      mockFetchResourceCallbackConfig,
      mockTerminologyCallback,
      mockTerminologyCallbackConfig
    );

    const response = (result as OutputParameters).parameter.find((p) => p.name === 'response')
      ?.resource as QuestionnaireResponse;
    const answersOf = (linkId: string) => response.item?.find((i) => i.linkId === linkId)?.answer;

    expect(answersOf('patient-id')).toEqual([{ valueString: 'test-patient' }]);
    expect(answersOf('vaccinated')).toEqual([
      { valueCoding: { system: SNOMED, code: '261665006', display: 'Unknown' } }
    ]);
    expect(answersOf('colours')).toEqual([{ valueString: 'red' }, { valueString: 'blue' }]);
    // An item with child items takes the other code path (constructGroupItem)
    expect(answersOf('smoker')).toEqual([
      { valueCoding: { system: SNOMED, code: '373067005', display: 'No' } }
    ]);
    expect(answersOf('recorded-status')).toEqual([{ valueString: 'active' }]);
    expect(response.item?.find((i) => i.linkId === 'no-default')).toBeUndefined();
  });
});

describe('populate - expressions not in text/fhirpath', () => {
  it('evaluates only text/fhirpath expressions and reports the others as not-supported', async () => {
    const mockContext = {
      resource: { resourceType: 'QuestionnaireResponse', status: 'in-progress' },
      rootResource: { resourceType: 'QuestionnaireResponse', status: 'in-progress' },
      patient: { resourceType: 'Patient', id: 'test-patient', birthDate: '1980-05-01' }
    };

    (createFhirPathContext as jest.Mock).mockImplementation(async () => mockContext);
    (resolveLookupPromises as jest.Mock).mockImplementation(async () => ({}));
    mockFetchResourceCallback.mockClear();

    const questionnaire = {
      resourceType: 'Questionnaire',
      id: 'expression-language-test',
      status: 'active',
      item: [
        {
          linkId: 'dob-fhirpath',
          type: 'date',
          extension: [
            {
              url: SDC_INITIAL_EXPR,
              valueExpression: { language: 'text/fhirpath', expression: '%patient.birthDate' }
            }
          ]
        },
        {
          linkId: 'dob-cql',
          type: 'date',
          extension: [
            {
              url: SDC_INITIAL_EXPR,
              valueExpression: { language: 'text/cql', expression: 'AgeInYears()' }
            }
          ]
        },
        {
          linkId: 'relative',
          type: 'group',
          repeats: true,
          extension: [
            {
              url: SDC_ITEM_POP_CTX,
              valueExpression: {
                name: 'relative',
                language: 'application/x-fhir-query',
                expression: 'RelatedPerson?patient={{%patient.id}}'
              }
            }
          ],
          item: [
            {
              linkId: 'relative-given',
              type: 'string',
              extension: [
                {
                  url: SDC_INITIAL_EXPR,
                  valueExpression: {
                    language: 'text/fhirpath',
                    expression: '%relative.name.first().given.first()'
                  }
                }
              ]
            }
          ]
        }
      ]
    };

    const inputParameters: InputParameters = {
      resourceType: 'Parameters',
      parameter: [
        { name: 'questionnaire', resource: questionnaire as any },
        { name: 'subject', valueReference: { type: 'Patient', reference: 'Patient/test-patient' } }
      ]
    };

    const result = (await populate(
      inputParameters,
      mockFetchResourceCallback,
      mockFetchResourceCallbackConfig,
      mockTerminologyCallback,
      mockTerminologyCallbackConfig
    )) as OutputParameters;

    const response = result.parameter.find((p) => p.name === 'response')
      ?.resource as QuestionnaireResponse;
    const outcome = result.parameter.find((p) => p.name === 'issues')?.resource as OperationOutcome;

    expect(response.item?.find((i) => i.linkId === 'dob-fhirpath')?.answer).toEqual([
      { valueDate: '1980-05-01' }
    ]);
    expect(response.item?.find((i) => i.linkId === 'dob-cql')).toBeUndefined();
    expect(response.item?.find((i) => i.linkId === 'relative')?.item ?? []).toEqual([]);
    expect(mockFetchResourceCallback).not.toHaveBeenCalled();

    expect(outcome.issue.map((i) => [i.code, i.details?.text])).toEqual([
      [
        'not-supported',
        'The initialExpression of item dob-cql is in text/cql, which is not supported, so it was not evaluated.'
      ],
      [
        'not-supported',
        'The itemPopulationContext of item relative is in application/x-fhir-query, which is not supported, so it was not evaluated.'
      ]
    ]);
  });
});

describe('populate - children of a skipped non-repeating itemPopulationContext', () => {
  it('populates children that do not use the skipped context, and reports those that do', async () => {
    const mockContext = {
      resource: { resourceType: 'QuestionnaireResponse', status: 'in-progress' },
      rootResource: { resourceType: 'QuestionnaireResponse', status: 'in-progress' },
      patient: { resourceType: 'Patient', id: 'test-patient', birthDate: '1980-05-01' }
    };

    (createFhirPathContext as jest.Mock).mockImplementation(async () => mockContext);
    (resolveLookupPromises as jest.Mock).mockImplementation(async () => ({}));

    // Repro from the review of #2221
    const questionnaire = {
      resourceType: 'Questionnaire',
      id: 'skipped-context-child',
      status: 'draft',
      item: [
        {
          linkId: 'grp',
          type: 'group',
          extension: [
            {
              url: SDC_ITEM_POP_CTX,
              valueExpression: { name: 'rel', language: 'text/cql', expression: '[RelatedPerson]' }
            }
          ],
          item: [
            {
              linkId: 'dob',
              text: 'Date of birth',
              type: 'date',
              extension: [
                {
                  url: SDC_INITIAL_EXPR,
                  valueExpression: { language: 'text/fhirpath', expression: '%patient.birthDate' }
                }
              ]
            },
            {
              linkId: 'rel-given',
              type: 'string',
              extension: [
                {
                  url: SDC_INITIAL_EXPR,
                  valueExpression: {
                    language: 'text/fhirpath',
                    expression: '%rel.name.first().given.first()'
                  }
                }
              ]
            }
          ]
        }
      ]
    };

    const inputParameters: InputParameters = {
      resourceType: 'Parameters',
      parameter: [
        { name: 'questionnaire', resource: questionnaire as any },
        { name: 'subject', valueReference: { type: 'Patient', reference: 'Patient/test-patient' } }
      ]
    };

    const result = (await populate(
      inputParameters,
      mockFetchResourceCallback,
      mockFetchResourceCallbackConfig,
      mockTerminologyCallback,
      mockTerminologyCallbackConfig
    )) as OutputParameters;

    const response = result.parameter.find((p) => p.name === 'response')
      ?.resource as QuestionnaireResponse;
    const outcome = result.parameter.find((p) => p.name === 'issues')?.resource as OperationOutcome;

    expect(response.item).toEqual([
      {
        linkId: 'grp',
        item: [{ linkId: 'dob', text: 'Date of birth', answer: [{ valueDate: '1980-05-01' }] }]
      }
    ]);

    expect(outcome.issue.map((i) => [i.code, i.details?.text])).toEqual([
      [
        'not-supported',
        'The itemPopulationContext of item grp is in text/cql, which is not supported, so it was not evaluated.'
      ],
      [
        'not-supported',
        'The initialExpression of item rel-given uses %rel, the itemPopulationContext of item grp, which was not evaluated, so it was not evaluated either.'
      ]
    ]);
  });
});

describe('populate - child items of a question nest within each answer', () => {
  const initialExpression = (expression: string) => ({
    url: SDC_INITIAL_EXPR,
    valueExpression: { language: 'text/fhirpath', expression }
  });

  const childItem = (linkId: string) => ({
    linkId,
    text: 'Child question',
    type: 'string',
    extension: [initialExpression("'child value'")]
  });

  const qQuestionWithChildItems = {
    resourceType: 'Questionnaire',
    status: 'draft',
    item: [
      {
        linkId: 'parent',
        text: 'Parent question',
        type: 'string',
        extension: [initialExpression("'parent value'")],
        item: [childItem('child')]
      },
      {
        linkId: 'parent-repeat',
        text: 'Repeating parent question',
        type: 'string',
        repeats: true,
        extension: [initialExpression("'first' | 'second'")],
        item: [childItem('child-repeat')]
      },
      {
        linkId: 'parent-choice',
        text: 'Choice parent question',
        type: 'choice',
        answerOption: [{ valueCoding: { system: 'sys', code: 'a', display: 'A' } }],
        extension: [initialExpression("'a'")],
        item: [childItem('child-choice')]
      },
      {
        linkId: 'parent-unanswered',
        text: 'Unanswered parent question',
        type: 'string',
        item: [childItem('child-unanswered')]
      },
      {
        linkId: 'group',
        text: 'Group',
        type: 'group',
        item: [childItem('child-group')]
      }
    ]
  };

  it('nests the child items within answer[].item, even when the question is unanswered, and keeps group child items in item.item', async () => {
    const mockContext = {
      resource: { resourceType: 'QuestionnaireResponse', status: 'in-progress' },
      rootResource: { resourceType: 'QuestionnaireResponse', status: 'in-progress' },
      patient: { resourceType: 'Patient', id: 'test-patient', active: true }
    };

    (createFhirPathContext as jest.Mock).mockImplementation(async () => mockContext);
    (resolveLookupPromises as jest.Mock).mockImplementation(async () => ({}));

    const inputParameters: InputParameters = {
      resourceType: 'Parameters',
      parameter: [
        { name: 'questionnaire', resource: qQuestionWithChildItems as any },
        { name: 'subject', valueReference: { type: 'Patient', reference: 'Patient/test-patient' } }
      ]
    };

    const result = await populate(
      inputParameters,
      mockFetchResourceCallback,
      mockFetchResourceCallbackConfig,
      mockTerminologyCallback,
      mockTerminologyCallbackConfig
    );

    const response = (result as OutputParameters).parameter.find((p) => p.name === 'response')
      ?.resource as QuestionnaireResponse;

    const childAnswer = (linkId: string) => [
      { linkId, text: 'Child question', answer: [{ valueString: 'child value' }] }
    ];

    expect(response.item).toEqual([
      {
        linkId: 'parent',
        text: 'Parent question',
        answer: [{ valueString: 'parent value', item: childAnswer('child') }]
      },
      {
        linkId: 'parent-repeat',
        text: 'Repeating parent question',
        answer: [
          { valueString: 'first', item: childAnswer('child-repeat') },
          { valueString: 'second', item: childAnswer('child-repeat') }
        ]
      },
      {
        linkId: 'parent-choice',
        text: 'Choice parent question',
        answer: [
          {
            valueCoding: { system: 'sys', code: 'a', display: 'A' },
            item: childAnswer('child-choice')
          }
        ]
      },
      // parent-unanswered has no answer, so its child items nest within an answer without a value
      {
        linkId: 'parent-unanswered',
        text: 'Unanswered parent question',
        answer: [{ item: childAnswer('child-unanswered') }]
      },
      {
        linkId: 'group',
        text: 'Group',
        item: childAnswer('child-group')
      }
    ]);

    // qrs-1: an item cannot have both answer and item
    for (const qrItem of response.item ?? []) {
      expect(qrItem.answer && qrItem.item).toBeFalsy();
    }

    // Each answer has its own copy of the child items
    const repeatAnswers = response.item?.[1]?.answer ?? [];
    expect(repeatAnswers[0]?.item).not.toBe(repeatAnswers[1]?.item);
  });
});

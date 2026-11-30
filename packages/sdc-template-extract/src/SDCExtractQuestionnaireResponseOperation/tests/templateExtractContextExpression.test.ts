import { extract } from '../utils';
import type { OutputParameters, ReturnParameter } from '../interfaces';
import { createInputParameters } from '../utils/createInputParameters';
import { getContextExpression } from '../utils/walkTemplate';
import type {
  Bundle,
  Expression,
  Extension,
  Observation,
  OperationOutcome,
  Questionnaire,
  QuestionnaireResponse
} from 'fhir/r4';

// Regression tests for https://github.com/aehrc/smart-forms/issues/2172
// A templateExtractContext given as valueExpression must be read like one given as valueString,
// and the name of a context Expression must be bound to each context result for child value expressions.

const mockFetchQuestionnaire = jest.fn();
const mockFetchQuestionnaireConfig = {
  sourceServerUrl: 'https://example.com/fhir',
  headers: { Authorization: 'Bearer token' }
};

const CONTEXT_URL =
  'http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-templateExtractContext';
const VALUE_URL =
  'http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-templateExtractValue';

function buildQuestionnaire(contextExtension: Extension, valueExpression: string): Questionnaire {
  return {
    resourceType: 'Questionnaire',
    id: 'Q',
    url: 'http://example.org/Questionnaire/Q',
    status: 'active',
    contained: [
      {
        resourceType: 'Observation',
        id: 'obsTemplate',
        status: 'final',
        code: { text: 'Symptoms' },
        component: [
          {
            extension: [contextExtension],
            code: { text: 'symptom' },
            _valueString: {
              extension: [{ url: VALUE_URL, valueString: valueExpression }]
            }
          } as any
        ]
      }
    ],
    item: [
      {
        linkId: 'symptoms',
        type: 'group',
        text: 'Symptoms',
        extension: [
          {
            url: 'http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-templateExtract',
            extension: [{ url: 'template', valueReference: { reference: '#obsTemplate' } }]
          }
        ],
        item: [{ linkId: 'symptom', type: 'string', text: 'Symptom', repeats: true }]
      }
    ]
  };
}

const QR: QuestionnaireResponse = {
  resourceType: 'QuestionnaireResponse',
  questionnaire: 'http://example.org/Questionnaire/Q',
  status: 'completed',
  item: [
    {
      linkId: 'symptoms',
      item: [
        {
          linkId: 'symptom',
          answer: [{ valueString: 'cough' }, { valueString: 'fever' }]
        }
      ]
    }
  ]
};

const EXPECTED_COMPONENTS = [
  { code: { text: 'symptom' }, valueString: 'cough' },
  { code: { text: 'symptom' }, valueString: 'fever' }
];

async function runExtract(questionnaire: Questionnaire) {
  const result = (await extract(
    createInputParameters(QR, questionnaire, undefined),
    mockFetchQuestionnaire,
    mockFetchQuestionnaireConfig
  )) as OutputParameters;

  const returnParam = result.parameter.find((p): p is ReturnParameter => p.name === 'return');
  const bundle = returnParam?.resource as Bundle;
  const observation = bundle.entry?.[0]?.resource as Observation;

  const issuesParam = result.parameter.find((p) => p.name === 'issues') as
    | { resource: OperationOutcome }
    | undefined;
  const issueTexts = (issuesParam?.resource.issue ?? []).map(
    (issue) => issue.details?.text ?? issue.diagnostics ?? ''
  );

  return { observation, issueTexts };
}

describe('templateExtractContext given as valueExpression (#2172)', () => {
  it('reads a valueString context (baseline)', async () => {
    const { observation, issueTexts } = await runExtract(
      buildQuestionnaire(
        { url: CONTEXT_URL, valueString: "item.where(linkId='symptom').answer" },
        'value'
      )
    );

    expect(observation.component).toEqual(EXPECTED_COMPONENTS);
    expect(issueTexts).toEqual([]);
  });

  it('reads a valueExpression context with language text/fhirpath', async () => {
    const { observation, issueTexts } = await runExtract(
      buildQuestionnaire(
        {
          url: CONTEXT_URL,
          valueExpression: {
            language: 'text/fhirpath',
            expression: "item.where(linkId='symptom').answer"
          }
        },
        'value'
      )
    );

    expect(observation.component).toEqual(EXPECTED_COMPONENTS);
    expect(issueTexts).toEqual([]);
  });

  it('reads a valueExpression context with language omitted', async () => {
    const { observation, issueTexts } = await runExtract(
      buildQuestionnaire(
        {
          url: CONTEXT_URL,
          valueExpression: { expression: "item.where(linkId='symptom').answer" } as Expression
        },
        'value'
      )
    );

    expect(observation.component).toEqual(EXPECTED_COMPONENTS);
    expect(issueTexts).toEqual([]);
  });

  it('binds the name of a context Expression for value expressions on the same node', async () => {
    const { observation, issueTexts } = await runExtract(
      buildQuestionnaire(
        {
          url: CONTEXT_URL,
          valueExpression: {
            name: 'symptomAnswer',
            language: 'text/fhirpath',
            expression: "item.where(linkId='symptom').answer"
          }
        },
        '%symptomAnswer.value'
      )
    );

    expect(observation.component).toEqual(EXPECTED_COMPONENTS);
    expect(issueTexts).toEqual([]);
  });

  it('binds the name of a context Expression for value expressions below the context node', async () => {
    const questionnaire = buildQuestionnaire(
      {
        url: CONTEXT_URL,
        valueExpression: {
          name: 'symptomAnswer',
          language: 'text/fhirpath',
          expression: "item.where(linkId='symptom').answer"
        }
      },
      '%symptomAnswer.value'
    );
    // Also fill component.code.text from the named context, one level below the context node
    const component = (questionnaire.contained![0] as Observation).component![0] as any;
    component.code = {
      _text: { extension: [{ url: VALUE_URL, valueString: '%symptomAnswer.value' }] }
    };

    const { observation, issueTexts } = await runExtract(questionnaire);

    expect(observation.component).toEqual([
      { code: { text: 'cough' }, valueString: 'cough' },
      { code: { text: 'fever' }, valueString: 'fever' }
    ]);
    expect(issueTexts).toEqual([]);
  });

  it('does not let a context name replace an existing variable such as %resource', async () => {
    const { observation, issueTexts } = await runExtract(
      buildQuestionnaire(
        {
          url: CONTEXT_URL,
          valueExpression: {
            name: 'resource',
            language: 'text/fhirpath',
            expression: "item.where(linkId='symptom').answer"
          }
        },
        // Reads %resource as the QuestionnaireResponse, so a replaced %resource would give no value
        "%resource.item.where(linkId='symptoms').item.where(linkId='symptom').answer.value.first()"
      )
    );

    expect(observation.component).toEqual([
      { code: { text: 'symptom' }, valueString: 'cough' },
      { code: { text: 'symptom' }, valueString: 'cough' }
    ]);
    expect(issueTexts).toEqual([
      'TemplateExtractContext on Observation.component[0].extension[0] has the name "resource", which is already a FHIRPath variable. The name was not bound, so %resource keeps its existing value.'
    ]);
  });

  it('warns about a valueExpression in a language other than FHIRPath and leaves the context unread', async () => {
    const { issueTexts } = await runExtract(
      buildQuestionnaire(
        {
          url: CONTEXT_URL,
          valueExpression: { language: 'text/cql', expression: 'Symptoms' }
        },
        'value'
      )
    );

    expect(issueTexts).toEqual([
      'Template obsTemplate: TemplateExtractContext extension found on Observation.component[0].extension[0] has no valueString or text/fhirpath valueExpression.'
    ]);
  });

  it('warns about a valueExpression with only a reference', async () => {
    const { issueTexts } = await runExtract(
      buildQuestionnaire(
        {
          url: CONTEXT_URL,
          valueExpression: { reference: 'http://example.org/Library/symptoms' } as Expression
        },
        'value'
      )
    );

    expect(issueTexts).toEqual([
      'Template obsTemplate: TemplateExtractContext extension found on Observation.component[0].extension[0] has no valueString or text/fhirpath valueExpression.'
    ]);
  });
});

describe('getContextExpression', () => {
  it('returns the valueString', () => {
    expect(getContextExpression({ url: CONTEXT_URL, valueString: 'item' })).toEqual({
      expression: 'item'
    });
  });

  it('returns a text/fhirpath valueExpression with its name', () => {
    expect(
      getContextExpression({
        url: CONTEXT_URL,
        valueExpression: { name: 'x', language: 'text/fhirpath', expression: 'item' }
      })
    ).toEqual({ expression: 'item', name: 'x' });
  });

  it('returns a valueExpression with no language and no name', () => {
    expect(
      getContextExpression({
        url: CONTEXT_URL,
        valueExpression: { expression: 'item' } as Expression
      })
    ).toEqual({ expression: 'item' });
  });

  it('returns null for another language, a reference only, or no value', () => {
    expect(
      getContextExpression({
        url: CONTEXT_URL,
        valueExpression: { language: 'text/cql', expression: 'item' }
      })
    ).toBeNull();
    expect(
      getContextExpression({
        url: CONTEXT_URL,
        valueExpression: { reference: 'Library/x' } as Expression
      })
    ).toBeNull();
    expect(getContextExpression({ url: CONTEXT_URL })).toBeNull();
  });
});

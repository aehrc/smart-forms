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
import type { OperationOutcomeIssue, Questionnaire } from 'fhir/r4';
import {
  expressionUsesVariable,
  getInitialExpression,
  getItemPopulationContext,
  readPopulationExpressions
} from '../utils/readPopulationExpressions';
import { QTestFhirContext } from './resources/QTestFhirContext';

const SDC_INITIAL_EXPR =
  'http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-initialExpression';
const SDC_ITEM_POP_CTX =
  'http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-itemPopulationContext';

describe('readPopulationExpressions', () => {
  const questionnaire = QTestFhirContext as Questionnaire;
  const { initialExpressions } = readPopulationExpressions(questionnaire);

  it('should extract x-fhir-query variables ObsBodyHeight and ObsBodyWeight', () => {
    expect(initialExpressions.q1.expression).toEqual('%ObsBodyHeight.toString()');
  });
});

describe('readPopulationExpressions - itemPopulationContext', () => {
  const questionnaire: Questionnaire = {
    resourceType: 'Questionnaire',
    status: 'active',
    item: [
      {
        linkId: 'non-repeat-field',
        type: 'string',
        extension: [
          {
            url: SDC_INITIAL_EXPR,
            valueExpression: { language: 'text/fhirpath', expression: '%patient.name.family' }
          }
        ]
      },
      {
        linkId: 'repeat-group',
        type: 'group',
        repeats: true,
        extension: [
          {
            url: SDC_ITEM_POP_CTX,
            valueExpression: {
              name: 'ConditionRepeat',
              language: 'text/fhirpath',
              expression: '%Condition.entry.resource'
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
          },
          {
            linkId: 'condition-code',
            type: 'open-choice',
            extension: [
              {
                url: SDC_INITIAL_EXPR,
                valueExpression: {
                  language: 'text/fhirpath',
                  expression: '%ConditionRepeat.code.coding'
                }
              }
            ]
          }
        ]
      }
    ]
  };

  const { initialExpressions, itemPopulationContexts } = readPopulationExpressions(questionnaire);

  it('should include initialExpression for non-repeat items', () => {
    expect(initialExpressions['non-repeat-field']).toBeDefined();
    expect(initialExpressions['non-repeat-field'].expression).toEqual('%patient.name.family');
  });

  it('should not include initialExpressions for children of an itemPopulationContext group', () => {
    expect(initialExpressions['condition-onset']).toBeUndefined();
    expect(initialExpressions['condition-code']).toBeUndefined();
  });

  it('should still register the itemPopulationContext', () => {
    expect(itemPopulationContexts['repeat-group']).toBeDefined();
    expect(itemPopulationContexts['repeat-group'].expression).toEqual(
      '%Condition.entry.resource'
    );
  });
});

describe('readPopulationExpressions - non-repeating itemPopulationContext', () => {
  // A non-repeating group with itemPopulationContext is a single-instance group whose
  // children's initialExpressions should be evaluated globally (once, against the full
  // context), not per-instance.
  const questionnaire: Questionnaire = {
    resourceType: 'Questionnaire',
    status: 'active',
    item: [
      {
        linkId: 'allergy-group',
        type: 'group',
        extension: [
          {
            url: SDC_ITEM_POP_CTX,
            valueExpression: {
              name: 'AllergyCtx',
              language: 'text/fhirpath',
              expression: '%AllergyBundle.entry.resource'
            }
          }
        ],
        item: [
          {
            linkId: 'allergy-display',
            type: 'string',
            extension: [
              {
                url: SDC_INITIAL_EXPR,
                valueExpression: {
                  language: 'text/fhirpath',
                  expression: '%AllergyCtx.code.coding.display'
                }
              }
            ]
          }
        ]
      }
    ]
  };

  const { initialExpressions, itemPopulationContexts } = readPopulationExpressions(questionnaire);

  it('includes children of a non-repeating itemPopulationContext group in initialExpressions', () => {
    expect(initialExpressions['allergy-display']).toBeDefined();
    expect(initialExpressions['allergy-display'].expression).toEqual(
      '%AllergyCtx.code.coding.display'
    );
  });

  it('registers the itemPopulationContext', () => {
    expect(itemPopulationContexts['allergy-group']).toBeDefined();
    expect(itemPopulationContexts['allergy-group'].expression).toEqual(
      '%AllergyBundle.entry.resource'
    );
  });
});

describe('readPopulationExpressions - expression language', () => {
  const questionnaire: Questionnaire = {
    resourceType: 'Questionnaire',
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
            valueExpression: { language: 'text/cql', expression: 'Patient.birthDate' }
          }
        ]
      },
      {
        linkId: 'height-query',
        type: 'decimal',
        extension: [
          {
            url: SDC_INITIAL_EXPR,
            valueExpression: {
              language: 'application/x-fhir-query',
              expression: 'Observation?code=8302-2&patient={{%patient.id}}'
            }
          }
        ]
      },
      {
        linkId: 'relatives',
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
            linkId: 'relative-name',
            type: 'string',
            extension: [
              {
                url: SDC_INITIAL_EXPR,
                valueExpression: { language: 'text/cql', expression: 'relative.name' }
              }
            ]
          }
        ]
      }
    ]
  };

  const issues: OperationOutcomeIssue[] = [];
  const { initialExpressions, itemPopulationContexts } = readPopulationExpressions(
    questionnaire,
    issues
  );

  it('keeps a text/fhirpath initialExpression', () => {
    expect(initialExpressions['dob-fhirpath'].expression).toEqual('%patient.birthDate');
  });

  it('skips initialExpressions in text/cql and application/x-fhir-query', () => {
    expect(initialExpressions['dob-cql']).toBeUndefined();
    expect(initialExpressions['height-query']).toBeUndefined();
  });

  it('skips an itemPopulationContext in application/x-fhir-query', () => {
    expect(itemPopulationContexts).toEqual({});
  });

  it('reports one not-supported warning per skipped expression, naming the item and language', () => {
    expect(issues).toHaveLength(4);
    expect(issues.every((i) => i.severity === 'warning' && i.code === 'not-supported')).toBe(true);
    expect(issues.map((i) => i.details?.text)).toEqual([
      'The initialExpression of item dob-cql is in text/cql, which is not supported, so it was not evaluated.',
      'The initialExpression of item height-query is in application/x-fhir-query, which is not supported, so it was not evaluated.',
      'The itemPopulationContext of item relatives is in application/x-fhir-query, which is not supported, so it was not evaluated.',
      'The initialExpression of item relative-name is in text/cql, which is not supported, so it was not evaluated.'
    ]);
  });

  it('getInitialExpression returns only text/fhirpath expressions', () => {
    const [fhirpathItem, cqlItem] = questionnaire.item!;
    expect(getInitialExpression(fhirpathItem)?.expression).toEqual('%patient.birthDate');
    expect(getInitialExpression(cqlItem)).toBeNull();
  });

  it('getItemPopulationContext returns only text/fhirpath expressions', () => {
    expect(getItemPopulationContext(questionnaire.item![3])).toBeNull();
  });
});

describe('readPopulationExpressions - children of a skipped itemPopulationContext', () => {
  const initialExpression = (expression: string) => [
    { url: SDC_INITIAL_EXPR, valueExpression: { language: 'text/fhirpath', expression } }
  ];

  const skippedContext = (name: string) => [
    {
      url: SDC_ITEM_POP_CTX,
      valueExpression: {
        name,
        language: 'application/x-fhir-query',
        expression: 'RelatedPerson?patient={{%patient.id}}'
      }
    }
  ];

  const questionnaire: Questionnaire = {
    resourceType: 'Questionnaire',
    status: 'active',
    item: [
      {
        linkId: 'relative',
        type: 'group',
        repeats: false,
        extension: skippedContext('relative'),
        item: [
          {
            linkId: 'relative-given',
            type: 'string',
            extension: initialExpression('%relative.name.first().given.first()')
          },
          {
            linkId: 'dob',
            type: 'date',
            extension: initialExpression('%patient.birthDate')
          },
          {
            linkId: 'similar-name',
            type: 'string',
            extension: initialExpression('%relativeName')
          },
          {
            linkId: 'nested-group',
            type: 'group',
            item: [
              {
                linkId: 'nested-relative-family',
                type: 'string',
                extension: initialExpression('%`relative`.name.first().family')
              }
            ]
          }
        ]
      },
      {
        linkId: 'relative-repeat',
        type: 'group',
        repeats: true,
        extension: skippedContext('relativeRepeat'),
        item: [
          {
            linkId: 'relative-repeat-dob',
            type: 'date',
            extension: initialExpression('%patient.birthDate')
          }
        ]
      }
    ]
  };

  it('does not read initialExpressions of children that use the skipped context, at any depth', () => {
    const { initialExpressions } = readPopulationExpressions(questionnaire, []);

    expect(initialExpressions['relative-given']).toBeUndefined();
    expect(initialExpressions['nested-relative-family']).toBeUndefined();
  });

  it('reads initialExpressions of children of a non-repeating group that do not use the skipped context', () => {
    const { initialExpressions } = readPopulationExpressions(questionnaire, []);

    expect(initialExpressions['dob']?.expression).toBe('%patient.birthDate');
    expect(initialExpressions['similar-name']?.expression).toBe('%relativeName');
  });

  it('does not read initialExpressions of children of a repeating group with a skipped context', () => {
    const { initialExpressions } = readPopulationExpressions(questionnaire, []);

    // A repeating group with a skipped context creates no instances
    expect(initialExpressions['relative-repeat-dob']).toBeUndefined();
  });

  it('reports a not-supported warning for the skipped context and for each child that uses it', () => {
    const issues: OperationOutcomeIssue[] = [];
    readPopulationExpressions(questionnaire, issues);

    expect(issues.map((issue) => issue.details?.text)).toEqual([
      'The itemPopulationContext of item relative is in application/x-fhir-query, which is not supported, so it was not evaluated.',
      'The initialExpression of item relative-given uses %relative, the itemPopulationContext of item relative, which was not evaluated, so it was not evaluated either.',
      'The initialExpression of item nested-relative-family uses %relative, the itemPopulationContext of item relative, which was not evaluated, so it was not evaluated either.',
      'The itemPopulationContext of item relative-repeat is in application/x-fhir-query, which is not supported, so it was not evaluated.'
    ]);
    expect(issues.every((issue) => issue.code === 'not-supported')).toBe(true);
  });
});

describe('expressionUsesVariable', () => {
  it('matches %name and %`name`', () => {
    expect(expressionUsesVariable('%rel.name', 'rel')).toBe(true);
    expect(expressionUsesVariable('%rel', 'rel')).toBe(true);
    expect(expressionUsesVariable("iif(%rel.exists(), 'y', 'n')", 'rel')).toBe(true);
    expect(expressionUsesVariable('%`rel`.name', 'rel')).toBe(true);
  });

  it('does not match a longer variable name or the name without %', () => {
    expect(expressionUsesVariable('%relative.name', 'rel')).toBe(false);
    expect(expressionUsesVariable('%rel_2.name', 'rel')).toBe(false);
    expect(expressionUsesVariable('rel.name', 'rel')).toBe(false);
  });

  it('treats special characters in the name literally', () => {
    expect(expressionUsesVariable('%`a.b`.name', 'a.b')).toBe(true);
    expect(expressionUsesVariable('%`axb`.name', 'a.b')).toBe(false);
  });
});

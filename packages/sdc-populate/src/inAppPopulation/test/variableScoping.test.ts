/*
 * Copyright 2026 Commonwealth Scientific and Industrial Research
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

import { beforeEach, afterEach, describe, expect, it, jest } from '@jest/globals';
import type {
  Extension,
  Patient,
  Questionnaire,
  QuestionnaireItem,
  QuestionnaireResponseItem
} from 'fhir/r4';
import { populateQuestionnaire } from '../utils/populateQuestionnaire';

// Tests for https://github.com/aehrc/smart-forms/issues/2166

const SDC = 'http://hl7.org/fhir/uv/sdc/StructureDefinition';
const FHIRPATH = 'text/fhirpath';
const X_FHIR_QUERY = 'application/x-fhir-query';

const patient: Patient = { resourceType: 'Patient', id: 'pat-1', gender: 'female' };

const patientLaunchContext: Extension = {
  url: `${SDC}/sdc-questionnaire-launchContext`,
  extension: [
    { url: 'name', valueCoding: { system: `${SDC}/launchContext`, code: 'patient' } },
    { url: 'type', valueCode: 'Patient' }
  ]
};

function variable(name: string, expression: string, language: string = FHIRPATH): Extension {
  return {
    url: 'http://hl7.org/fhir/StructureDefinition/variable',
    valueExpression: { name, language, expression }
  };
}

function populationContext(name: string, expression: string): Extension {
  return {
    url: `${SDC}/sdc-questionnaire-itemPopulationContext`,
    valueExpression: { name, language: FHIRPATH, expression }
  };
}

function question(
  linkId: string,
  initialExpression: string,
  extension: Extension[] = []
): QuestionnaireItem {
  return {
    linkId,
    type: 'string',
    extension: [
      ...extension,
      {
        url: `${SDC}/sdc-questionnaire-initialExpression`,
        valueExpression: { language: FHIRPATH, expression: initialExpression }
      }
    ]
  };
}

function group(
  linkId: string,
  extension: Extension[],
  item: QuestionnaireItem[],
  repeats = false
): QuestionnaireItem {
  return { linkId, type: 'group', repeats, extension, item };
}

function getAnswers(items: QuestionnaireResponseItem[] = []): [string, unknown][] {
  return items.flatMap((item) => [
    ...(item.answer ?? []).map((answer): [string, unknown] => [item.linkId, answer.valueString]),
    ...getAnswers(item.item)
  ]);
}

// Resolves a query to a resource with the query as its id. Queries containing "fail" are rejected.
const fetchResourceCallback = jest.fn(async (query: string) => {
  if (query.includes('fail')) {
    throw new Error('Not found');
  }
  return { resourceType: 'Basic', id: query };
});

async function populateItems(item: QuestionnaireItem[], rootExtension: Extension[] = []) {
  const questionnaire: Questionnaire = {
    resourceType: 'Questionnaire',
    status: 'active',
    extension: [patientLaunchContext, ...rootExtension],
    item
  };

  const { populateResult } = await populateQuestionnaire({
    questionnaire,
    fetchResourceCallback,
    fetchResourceRequestConfig: { sourceServerUrl: 'https://example.com/fhir' },
    patient
  });

  return {
    answers: getAnswers(populateResult?.populatedResponse.item),
    context: populateResult?.populatedContext ?? {},
    issues: populateResult?.issues?.issue ?? []
  };
}

describe('population variable scoping', () => {
  beforeEach(() => {
    // populateQuestionnaire leaves its 30 second timeout running
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    fetchResourceCallback.mockClear();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('gives each copy of a module its own value, and the root its own', async () => {
    const { answers, context, issues } = await populateItems(
      [
        group('bp1', [variable('prefix', "'bp1.'")], [question('bp1.prefix', '%prefix')]),
        group('bp2', [variable('prefix', "'bp2.'")], [question('bp2.prefix', '%prefix')]),
        question('root.prefix', "%prefix + 'root'")
      ],
      [variable('prefix', "''")]
    );

    expect(answers).toEqual([
      ['bp1.prefix', 'bp1.'],
      ['bp2.prefix', 'bp2.'],
      ['root.prefix', 'root']
    ]);
    expect(context.prefix).toEqual(['']);
    expect(issues).toEqual([]);
  });

  it('separates sibling items whatever their linkIds, and leaves the ambiguous name out of the context', async () => {
    const { answers, context } = await populateItems([
      group('a', [variable('x', "'from a'")], [question('a1', '%x')]),
      group('2', [variable('x', "'from 2'"), variable('y', "'only 2'")], [question('21', '%x')])
    ]);

    expect(answers).toEqual([
      ['a1', 'from a'],
      ['21', 'from 2']
    ]);
    expect(context).not.toHaveProperty('x');
    expect(context.y).toEqual(['only 2']);
  });

  it('lets an inner item override an outer item, and read the outer value while doing so', async () => {
    const { answers } = await populateItems([
      group(
        'outer',
        [variable('x', "'outer'")],
        [
          group('inner', [variable('x', "%x + '-inner'")], [question('q-inner', '%x')]),
          question('q-outer', '%x')
        ]
      )
    ]);

    expect(answers).toEqual([
      ['q-inner', 'outer-inner'],
      ['q-outer', 'outer']
    ]);
  });

  it('applies a variable declared on a question to that question', async () => {
    const { answers } = await populateItems([question('q', '%x', [variable('x', "'own'")])]);

    expect(answers).toEqual([['q', 'own']]);
  });

  it('keeps a launch context outside the item that reuses its name', async () => {
    const { answers, context } = await populateItems([
      group('g', [variable('patient', "'not a patient'")], [question('g1', '%patient')]),
      question('q', '%patient.id')
    ]);

    expect(answers).toEqual([
      ['g1', 'not a patient'],
      ['q', 'pat-1']
    ]);
    expect(context.patient).toEqual(patient);
  });

  it('keeps a root variable outside the group whose itemPopulationContext reuses its name', async () => {
    const { answers, context } = await populateItems(
      [
        group('g', [populationContext('x', "'context'")], [question('g1', '%x')]),
        question('q', '%x')
      ],
      [variable('x', "'variable'")]
    );

    expect(answers).toEqual([
      ['g1', 'context'],
      ['q', 'variable']
    ]);
    expect(context.x).toEqual(['variable']);
  });

  it('builds the repetitions of each repeating group from its own itemPopulationContext', async () => {
    const { answers, issues } = await populateItems([
      group('g', [populationContext('c', "'g1' | 'g2'")], [question('gq', '%c.toString()')], true),
      group('h', [populationContext('c', "'h1'")], [question('hq', '%c.toString()')], true)
    ]);

    expect(answers).toEqual([
      ['gq', 'g1'],
      ['gq', 'g2'],
      ['hq', 'h1']
    ]);
    expect(issues).toEqual([]);
  });

  it('evaluates the variables of a repeating group child for each repetition', async () => {
    const { answers } = await populateItems([
      group(
        'g',
        [variable('suffix', "'!'"), populationContext('c', "'g1' | 'g2'")],
        [question('q', '%c.toString() + %y', [variable('y', '%c.first() + %suffix')])],
        true
      )
    ]);

    expect(answers).toEqual([
      ['q', 'g1g1!'],
      ['q', 'g2g2!']
    ]);
  });

  it('builds the repetitions of nested repeating groups that share a name', async () => {
    const { answers } = await populateItems([
      group(
        'outer',
        [populationContext('c', "'o1' | 'o2'")],
        [
          question('oq', '%c.toString()'),
          group('inner', [populationContext('c', "'i1'")], [question('iq', '%c.toString()')], true)
        ],
        true
      )
    ]);

    expect(answers).toEqual([
      ['oq', 'o1'],
      ['iq', 'i1'],
      ['oq', 'o2'],
      ['iq', 'i1']
    ]);
  });

  describe('x-fhir-query variables', () => {
    const query = (name: string, expression: string) => variable(name, expression, X_FHIR_QUERY);

    it('binds each result to the item that declares it', async () => {
      const { answers, context } = await populateItems(
        [
          group('a', [query('x', 'Basic?p={{%patient.id}}&of=a')], [question('a1', '%x.id')]),
          group('b', [query('x', 'Basic?of=b')], [question('b1', '%x.id')]),
          group('c', [variable('x', "'fhirpath'")], [question('c1', '%x')]),
          question('q', '%x.id')
        ],
        [query('x', 'Basic?of=root')]
      );

      expect(answers).toEqual([
        ['a1', 'Basic?p=pat-1&of=a'],
        ['b1', 'Basic?of=b'],
        ['c1', 'fhirpath'],
        ['q', 'Basic?of=root']
      ]);
      expect(context.x.id).toBe('Basic?of=root');
    });

    it('returns an unambiguous item result in the context, because the renderer reads it from there', async () => {
      const { context } = await populateItems([
        group('a', [query('same', 'Basic?1'), query('only', 'Basic?2')], []),
        group('b', [query('same', 'Basic?1')], [])
      ]);

      expect(context.same.id).toBe('Basic?1');
      expect(context.only.id).toBe('Basic?2');
      // The query that both items share is fetched once
      expect(fetchResourceCallback).toHaveBeenCalledTimes(2);
    });

    it('binds a query declared by both the root and an item to both', async () => {
      const { answers } = await populateItems(
        [
          group(
            'a',
            [variable('x', "'hidden'")],
            [group('b', [query('x', 'Basic?1')], [question('b1', '%x.id')])]
          ),
          question('q', '%x.id')
        ],
        [query('x', 'Basic?1')]
      );

      expect(answers).toEqual([
        ['b1', 'Basic?1'],
        ['q', 'Basic?1']
      ]);
    });
  });

  it('does not read an outer value in place of a declaration that failed', async () => {
    const { answers, issues } = await populateItems(
      [
        group('a', [variable('x', "'a' * 2")], [question('a1', '%x')]),
        group('b', [variable('x', 'Basic?fail', X_FHIR_QUERY)], [question('b1', '%x')]),
        group('c', [populationContext('x', "'a' * 2")], [question('c1', '%x')]),
        question('q', '%x')
      ],
      [variable('x', "'root'")]
    );

    expect(answers).toEqual([['q', 'root']]);
    expect(issues).toHaveLength(3);
  });

  it('does not make a name visible outside the item that declares it', async () => {
    const { answers, issues } = await populateItems([
      group('a', [variable('x', "'a'")], []),
      question('q', '%x')
    ]);

    expect(answers).toEqual([]);
    expect(issues).toHaveLength(1);
  });
});

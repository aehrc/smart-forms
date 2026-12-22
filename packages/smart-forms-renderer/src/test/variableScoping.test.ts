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

import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type {
  Extension,
  Questionnaire,
  QuestionnaireItem,
  QuestionnaireResponse,
  QuestionnaireResponseItem
} from 'fhir/r4';
import { questionnaireResponseStore, questionnaireStore } from '../stores';
import { assignRepeatIds } from '../utils/assignRepeatIds';
import { buildForm, destroyForm } from '../utils/manageForm';
import { isHiddenByEnableWhen } from '../utils/qItem';

// nanoid is mocked to a constant globally - repeat instances need distinct ids here
jest.mock('nanoid', () => {
  let count = 0;
  return { nanoid: () => `id-${++count}` };
});

// Tests for https://github.com/aehrc/smart-forms/issues/2166. They run the real stores and FHIRPath engine.

const SDC = 'http://hl7.org/fhir/uv/sdc/StructureDefinition';
const FHIRPATH = 'text/fhirpath';

function variable(name: string, expression: string, language = FHIRPATH): Extension {
  return {
    url: 'http://hl7.org/fhir/StructureDefinition/variable',
    valueExpression: { name, language, expression }
  };
}

function expressionExtension(name: string, expression: string): Extension {
  return {
    url: `${SDC}/sdc-questionnaire-${name}`,
    valueExpression: { language: FHIRPATH, expression }
  };
}

function calculated(
  linkId: string,
  expression: string,
  type: QuestionnaireItem['type'] = 'string',
  extension: Extension[] = []
): QuestionnaireItem {
  return {
    linkId,
    type,
    extension: [...extension, expressionExtension('calculatedExpression', expression)]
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

function constraint(key: string, expression: string, location?: string): Extension {
  return {
    url: 'http://hl7.org/fhir/StructureDefinition/targetConstraint',
    extension: [
      { url: 'key', valueId: key },
      { url: 'severity', valueCode: 'error' },
      { url: 'expression', valueExpression: { language: FHIRPATH, expression } },
      { url: 'human', valueString: key },
      ...(location ? [{ url: 'location', valueString: location }] : [])
    ]
  };
}

function answered(linkId: string, value: string | number): QuestionnaireResponseItem {
  return {
    linkId,
    answer: [typeof value === 'number' ? { valueInteger: value } : { valueString: value }]
  };
}

function med(dose: number, ...others: QuestionnaireResponseItem[]): QuestionnaireResponseItem {
  return { linkId: 'med', item: [answered('dose', dose), ...others] };
}

function toResponse(item: QuestionnaireResponseItem[]): QuestionnaireResponse {
  return { resourceType: 'QuestionnaireResponse', status: 'in-progress', item };
}

async function build(
  item: QuestionnaireItem[],
  options: {
    rootExtension?: Extension[];
    responseItem?: QuestionnaireResponseItem[];
    additionalContext?: Record<string, unknown>;
  } = {}
) {
  const questionnaire: Questionnaire = {
    resourceType: 'Questionnaire',
    status: 'active',
    extension: options.rootExtension,
    item
  };
  await buildForm({
    questionnaire,
    questionnaireResponse: options.responseItem && toResponse(options.responseItem),
    additionalContext: options.additionalContext,
    terminologyServerUrl: 'https://example.com/fhir'
  });
}

function getItems(): QuestionnaireResponseItem[] {
  return questionnaireResponseStore.getState().updatableResponse.item ?? [];
}

// Update the form's response, as a field does when the user changes an answer
async function update(
  getUpdatedItems: (items: QuestionnaireResponseItem[]) => QuestionnaireResponseItem[]
) {
  const response = structuredClone(questionnaireResponseStore.getState().updatableResponse);
  const { sourceQuestionnaire, updateExpressions } = questionnaireStore.getState();
  // The form update queue assigns ids to new repetitions before it updates the expressions
  const updatedResponse = assignRepeatIds(sourceQuestionnaire, {
    ...response,
    item: getUpdatedItems(response.item ?? [])
  });
  await updateExpressions(updatedResponse, false);
}

function getValues(linkId: string, items = getItems()): unknown[] {
  return items.flatMap((item) => [
    ...(item.linkId === linkId
      ? (item.answer ?? []).map((a) => a.valueString ?? a.valueInteger ?? a.valueQuantity)
      : []),
    ...getValues(linkId, item.item ?? [])
  ]);
}

const DOSE = "%context.item.where(linkId='dose').answer.value";
const doseItem: QuestionnaireItem = { linkId: 'dose', type: 'integer' };

describe('renderer variable scoping', () => {
  let warn: jest.SpiedFunction<typeof console.warn>;
  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    destroyForm();
    jest.restoreAllMocks();
  });

  it('reads the answers of its own copy when a module is included twice', async () => {
    const flag =
      "iif(%resource.descendants().where(linkId = %linkIdPrefix + 'systolic').answer.value > 140, 'high', 'normal')";
    const copy = (prefix: string) =>
      group(
        prefix,
        [variable('linkIdPrefix', `'${prefix}.'`)],
        [{ linkId: `${prefix}.systolic`, type: 'integer' }, calculated(`${prefix}.flag`, flag)]
      );
    await build([copy('bp1'), copy('bp2')], {
      responseItem: [
        { linkId: 'bp1', item: [answered('bp1.systolic', 120)] },
        { linkId: 'bp2', item: [answered('bp2.systolic', 150)] }
      ]
    });

    expect(getValues('bp1.flag')).toEqual(['normal']);
    expect(getValues('bp2.flag')).toEqual(['high']);
    expect(questionnaireStore.getState().fhirPathContext).not.toHaveProperty('linkIdPrefix');
    expect(warn).not.toHaveBeenCalled();
  });

  it('separates root, outer and inner values, and keeps a launch context outside the item reusing its name', async () => {
    await build(
      [
        group(
          'outer',
          [variable('x', "%x + '-outer'"), variable('patient', "'not a patient'")],
          [
            calculated('q1', '%x'),
            group('inner', [variable('x', "%x + '-inner'")], [calculated('q2', '%x')]),
            calculated('p1', '%patient')
          ]
        ),
        calculated('q0', '%x'),
        calculated('p0', '%patient.id'),
        calculated('own', '%x', 'string', [variable('x', "'own'")]),
        { linkId: 'any', type: 'string' }
      ],
      {
        rootExtension: [variable('x', "'root'")],
        responseItem: [answered('any', 'a')],
        additionalContext: { patient: { resourceType: 'Patient', id: 'pat-1' } }
      }
    );

    expect(getValues('q0')).toEqual(['root']);
    expect(getValues('q1')).toEqual(['root-outer']);
    expect(getValues('q2')).toEqual(['root-outer-inner']);
    expect(getValues('own')).toEqual(['own']);
    expect(getValues('p0')).toEqual(['pat-1']);
    expect(getValues('p1')).toEqual(['not a patient']);
  });

  it('does not read an outer value in place of a variable that failed', async () => {
    await build(
      [
        group('g', [variable('x', "'a' * 2")], [calculated('q', '%x')]),
        { linkId: 'any', type: 'string' }
      ],
      { rootExtension: [variable('x', "'root'")], responseItem: [answered('any', 'a')] }
    );

    expect(getValues('q')).toEqual([]);
  });

  it('reads item x-fhir-query results from additionalContext, unless the root uses the name for something else', async () => {
    const query = 'application/x-fhir-query';
    const obs = (id: string) => ({ resourceType: 'Observation', id });
    await build(
      [
        group(
          'g',
          [variable('obs', 'Observation?1', query), variable('x', 'Observation?2', query)],
          [calculated('q1', '%obs.id'), calculated('q2', '%x.id')]
        ),
        calculated('q3', '%x'),
        { linkId: 'any', type: 'string' }
      ],
      {
        rootExtension: [variable('x', "'root'")],
        responseItem: [answered('any', 'a')],
        additionalContext: { obs: obs('obs-1') }
      }
    );

    expect(getValues('q1')).toEqual(['obs-1']);
    expect(getValues('q2')).toEqual([]);
    expect(getValues('q3')).toEqual(['root']);
  });

  it('evaluates enableWhen, constraints and option toggles in the scope of their item', async () => {
    const copy = (id: string) =>
      group(
        id,
        [variable('isA', `'${id}' = 'a'`), constraint(`${id}-ok`, '%isA')],
        [
          {
            linkId: `${id}-shown`,
            type: 'string',
            extension: [expressionExtension('enableWhenExpression', '%isA')]
          },
          {
            linkId: `${id}-choice`,
            type: 'choice',
            answerOption: [{ valueString: 'o' }],
            extension: [
              {
                url: `${SDC}/sdc-questionnaire-answerOptionsToggleExpression`,
                extension: [
                  { url: 'option', valueString: 'o' },
                  { url: 'expression', valueExpression: { language: FHIRPATH, expression: '%isA' } }
                ]
              }
            ]
          }
        ]
      );
    // Declared on the root but located on an item: reads the root's variables
    const rootConstraint = constraint('root-ok', '%isA', "Questionnaire.item.where(linkId='b')");
    await build([copy('a'), copy('b')], {
      rootExtension: [variable('isA', 'true'), rootConstraint]
    });

    const state = questionnaireStore.getState();
    expect(state.enableWhenExpressions.singleExpressions['a-shown'].isEnabled).toBe(true);
    expect(state.enableWhenExpressions.singleExpressions['b-shown'].isEnabled).toBe(false);
    expect(state.answerOptionsToggleExpressions['a-choice'][0].isEnabled).toBe(true);
    expect(state.answerOptionsToggleExpressions['b-choice'][0].isEnabled).toBe(false);
    expect(state.targetConstraints['a-ok'].isInvalid).toBe(false);
    expect(state.targetConstraints['b-ok'].isInvalid).toBe(true);
    expect(state.targetConstraints['root-ok'].isInvalid).toBe(false);
  });

  describe('repeating groups', () => {
    const medGroup = (extension: Extension[], ...items: QuestionnaireItem[]) =>
      group('med', extension, [doseItem, ...items], true);

    it('calculates a value for each repetition, and recalculates only what changed', async () => {
      await build(
        [medGroup([variable('dose', DOSE)], calculated('double', '%dose * 2', 'integer'))],
        { responseItem: [med(1), med(2), med(3)] }
      );
      expect(getValues('double')).toEqual([2, 4, 6]);
      expect(warn).not.toHaveBeenCalled();

      // The user overrides the first calculated answer and changes the second dose
      await update(([first, , third]) => [
        { ...first, item: [answered('dose', 1), answered('double', 99)] },
        { ...getItems()[1], item: [answered('dose', 5), answered('double', 4)] },
        third
      ]);
      expect(getValues('double')).toEqual([99, 10, 6]);
    });

    it('fills added repetitions and keeps the others when one is removed or moved', async () => {
      await build(
        [medGroup([variable('dose', DOSE)], calculated('double', '%dose * 2', 'integer'))],
        { responseItem: [med(1), med(2)] }
      );

      await update((items) => [...items, med(7)]);
      expect(getValues('double')).toEqual([2, 4, 14]);

      await update(([, second, third]) => [third, second]);
      expect(getValues('dose')).toEqual([7, 2]);
      expect(getValues('double')).toEqual([14, 4]);

      await update(([first, second]) => [
        { ...first, item: [answered('double', 14), answered('dose', 8)] },
        second
      ]);
      expect(getValues('double')).toEqual([16, 4]);
    });

    it('clears a calculated answer only in the repetition that lost its input', async () => {
      const note: QuestionnaireItem = { linkId: 'note', type: 'string' };
      await build(
        [medGroup([variable('dose', DOSE)], note, calculated('double', '%dose * 2', 'integer'))],
        { responseItem: [med(1, answered('note', 'n')), med(2)] }
      );

      await update(([first, second]) => [
        { ...first, item: (first.item ?? []).filter(({ linkId }) => linkId !== 'dose') },
        second
      ]);
      expect(getValues('double')).toEqual([4]);
      expect(getValues('note')).toEqual(['n']);
    });

    it('chains calculations and nested repeating groups within their own repetition', async () => {
      const x = (linkId: string) => `%context.item.where(linkId='${linkId}').answer.value`;
      await build(
        [
          group(
            'outer',
            [variable('a', x('a')), variable('sum', x('sum'))],
            [
              { linkId: 'a', type: 'integer' },
              calculated('sum', '%a + 100', 'integer'),
              group(
                'inner',
                [variable('b', x('b'))],
                [{ linkId: 'b', type: 'integer' }, calculated('total', '%sum + %b', 'integer')],
                true
              )
            ],
            true
          )
        ],
        {
          responseItem: [
            {
              linkId: 'outer',
              item: [
                answered('a', 1),
                { linkId: 'inner', item: [answered('b', 10)] },
                { linkId: 'inner', item: [answered('b', 20)] }
              ]
            },
            {
              linkId: 'outer',
              item: [answered('a', 2), { linkId: 'inner', item: [answered('b', 30)] }]
            }
          ]
        }
      );

      expect(getValues('sum')).toEqual([101, 102]);
      expect(getValues('total')).toEqual([111, 121, 132]);
    });

    it('keeps one value for an expression that does not read a variable of the group', async () => {
      await build(
        [
          { linkId: 'source', type: 'integer' },
          medGroup([variable('dose', DOSE)], calculated('copy', '%source', 'integer'))
        ],
        {
          rootExtension: [variable('source', "%resource.item.where(linkId='source').answer.value")],
          responseItem: [answered('source', 5), med(1), med(2)]
        }
      );

      expect(getValues('copy')).toEqual([5, 5]);
      expect(
        questionnaireStore.getState().calculatedExpressions['copy'][0].instanceValues
      ).toBeUndefined();
    });

    it('enables an item in each repetition by its own value', async () => {
      await build(
        [
          medGroup([variable('dose', DOSE)], {
            linkId: 'reason',
            type: 'string',
            extension: [expressionExtension('enableWhenExpression', '%dose > 2')]
          })
        ],
        { responseItem: [med(3), med(1)] }
      );

      const isHidden = (parentRepeatGroupIndex?: number) => {
        const { enableWhenItems, enableWhenExpressions } = questionnaireStore.getState();
        return isHiddenByEnableWhen({
          linkId: 'reason',
          enableWhenIsActivated: true,
          enableWhenItems,
          enableWhenExpressions,
          parentRepeatGroupIndex
        });
      };
      // Index 2 is a repetition the user just added
      expect([isHidden(0), isHidden(1), isHidden(2)]).toEqual([false, true, true]);
    });

    it('reports a constraint that any repetition violates', async () => {
      await build([medGroup([variable('dose', DOSE), constraint('max', '%dose < 5')])], {
        responseItem: [med(9), med(1)]
      });
      const isInvalid = () => questionnaireStore.getState().targetConstraints['max'].isInvalid;
      expect(isInvalid()).toBe(true);

      await update(([, second]) => [second]);
      expect(isInvalid()).toBe(false);
    });
  });
});

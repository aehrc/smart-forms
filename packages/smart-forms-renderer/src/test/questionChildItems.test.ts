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

// Issue #2228: a question (non-group item) nests its child items within each answer (answer[].item),
// as FHIR R4 requires. The calculation engine, removeEmptyAnswersFromResponse and validation must
// read and write them there.

import { afterEach, describe, expect, test } from '@jest/globals';
import type {
  Questionnaire,
  QuestionnaireItem,
  QuestionnaireResponse,
  QuestionnaireResponseItem
} from 'fhir/r4';
import { questionnaireResponseStore } from '../stores';
import { formUpdateQueueStore } from '../stores/formUpdateQueueStore';
import { buildForm, destroyForm, removeEmptyAnswersFromResponse } from '../utils/manageForm';
import { validateForm } from '../utils/validate';

const calculatedExpression = (expression: string) => [
  {
    url: 'http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-calculatedExpression',
    valueExpression: { language: 'text/fhirpath', expression }
  }
];

function questionnaire(items: QuestionnaireItem[]): Questionnaire {
  return { resourceType: 'Questionnaire', status: 'draft', item: items };
}

function response(items: QuestionnaireResponseItem[]): QuestionnaireResponse {
  return { resourceType: 'QuestionnaireResponse', status: 'in-progress', item: items };
}

function getUpdatableQrItem(linkId: string): QuestionnaireResponseItem | undefined {
  return questionnaireResponseStore
    .getState()
    .updatableResponse.item?.find((qrItem) => qrItem.linkId === linkId);
}

// Let the form update queue finish
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 100));
}

afterEach(async () => {
  await settle();
  formUpdateQueueStore.setState({ queue: [], isProcessing: false });
  destroyForm();
});

describe('calculatedExpression on a question with child items', () => {
  // parent is calculated from src, child-a is filled in by the user
  const calculatedParentQuestionnaire = questionnaire([
    { linkId: 'src', text: 'Source', type: 'string' },
    {
      linkId: 'parent',
      text: 'Parent',
      type: 'string',
      extension: calculatedExpression("%resource.item.where(linkId='src').answer.value + '!'"),
      item: [{ linkId: 'child-a', text: 'Child A', type: 'string' }]
    }
  ]);

  const calculatedParentResponse = response([
    { linkId: 'src', answer: [{ valueString: 'x' }] },
    {
      linkId: 'parent',
      answer: [
        {
          valueString: 'x!',
          item: [{ linkId: 'child-a', answer: [{ valueString: 'kept' }] }]
        }
      ]
    }
  ]);

  test('keeps the child items of a calculated question when the form is built', async () => {
    await buildForm({
      questionnaire: calculatedParentQuestionnaire,
      questionnaireResponse: calculatedParentResponse
    });
    await settle();

    const parent = getUpdatableQrItem('parent');
    expect(parent?.answer).toHaveLength(1);
    expect(parent?.answer?.[0]?.valueString).toBe('x!');
    expect(parent?.answer?.[0]?.item).toEqual([
      { linkId: 'child-a', answer: [{ valueString: 'kept' }] }
    ]);
    expect(parent?.item).toBeUndefined();
  });

  test('moves the child items to the recalculated answer when the value changes', async () => {
    await buildForm({
      questionnaire: calculatedParentQuestionnaire,
      questionnaireResponse: calculatedParentResponse
    });
    await settle();

    const updatedResponse = structuredClone(
      questionnaireResponseStore.getState().updatableResponse
    );
    updatedResponse.item!.find((qrItem) => qrItem.linkId === 'src')!.answer = [
      { valueString: 'y' }
    ];
    formUpdateQueueStore.getState().enqueueFormUpdate({ questionnaireResponse: updatedResponse });
    await settle();

    const parent = getUpdatableQrItem('parent');
    expect(parent?.answer?.[0]?.valueString).toBe('y!');
    expect(parent?.answer?.[0]?.item).toEqual([
      { linkId: 'child-a', answer: [{ valueString: 'kept' }] }
    ]);
  });

  // parent is filled in by the user, child-calc is calculated from src
  const calculatedChildQuestionnaire = questionnaire([
    { linkId: 'src', text: 'Source', type: 'string' },
    {
      linkId: 'parent',
      text: 'Parent',
      type: 'string',
      item: [
        {
          linkId: 'child-calc',
          text: 'Child calc',
          type: 'string',
          extension: calculatedExpression("%resource.item.where(linkId='src').answer.value + '?'")
        }
      ]
    }
  ]);

  test('writes a calculated child item within the answer of its parent question', async () => {
    await buildForm({
      questionnaire: calculatedChildQuestionnaire,
      questionnaireResponse: response([
        { linkId: 'src', answer: [{ valueString: 'x' }] },
        { linkId: 'parent', answer: [{ valueString: 'p' }] }
      ])
    });
    await settle();

    const parent = getUpdatableQrItem('parent');
    expect(parent?.item).toBeUndefined();
    expect(parent?.answer).toEqual([
      {
        valueString: 'p',
        item: [
          expect.objectContaining({
            linkId: 'child-calc',
            answer: [expect.objectContaining({ valueString: 'x?' })]
          })
        ]
      }
    ]);
  });

  test('keeps a calculated child item of an unanswered question in an answer without a value', async () => {
    await buildForm({
      questionnaire: calculatedChildQuestionnaire,
      questionnaireResponse: response([{ linkId: 'src', answer: [{ valueString: 'x' }] }])
    });
    await settle();

    const parent = getUpdatableQrItem('parent');
    expect(parent?.item).toBeUndefined();
    expect(parent?.answer).toEqual([
      {
        item: [
          expect.objectContaining({
            linkId: 'child-calc',
            answer: [expect.objectContaining({ valueString: 'x?' })]
          })
        ]
      }
    ]);
  });

  test('writes a calculated child item within each answer of a repeating question', async () => {
    const repeatingQuestionnaire = structuredClone(calculatedChildQuestionnaire);
    repeatingQuestionnaire.item![1].repeats = true;

    await buildForm({
      questionnaire: repeatingQuestionnaire,
      questionnaireResponse: response([
        { linkId: 'src', answer: [{ valueString: 'x' }] },
        { linkId: 'parent', answer: [{ valueString: 'p1' }, { valueString: 'p2' }] }
      ])
    });
    await settle();

    const parent = getUpdatableQrItem('parent');
    expect(parent?.answer?.map((answer) => answer.valueString)).toEqual(['p1', 'p2']);
    for (const answer of parent?.answer ?? []) {
      expect(answer.item?.[0]?.answer?.[0]?.valueString).toBe('x?');
    }
  });
});

describe('removeEmptyAnswersFromResponse on a question with child items', () => {
  const parentQuestionnaire = questionnaire([
    {
      linkId: 'parent',
      text: 'Parent',
      type: 'string',
      item: [
        { linkId: 'child-a', text: 'Child A', type: 'string' },
        { linkId: 'child-b', text: 'Child B', type: 'string' }
      ]
    }
  ]);

  test('removes empty child items within an answer and keeps filled ones', async () => {
    const responseToClean = response([
      {
        linkId: 'parent',
        answer: [
          {
            valueString: 'p',
            item: [
              { linkId: 'child-a', answer: [{ valueString: '   ' }] },
              { linkId: 'child-b', answer: [{ valueString: 'b' }] }
            ]
          }
        ]
      }
    ]);
    await buildForm({ questionnaire: parentQuestionnaire, questionnaireResponse: responseToClean });

    const cleaned = removeEmptyAnswersFromResponse(parentQuestionnaire, responseToClean);

    expect(cleaned.item).toEqual([
      {
        linkId: 'parent',
        text: 'Parent',
        answer: [
          {
            valueString: 'p',
            item: [{ linkId: 'child-b', text: 'Child B', answer: [{ valueString: 'b' }] }]
          }
        ]
      }
    ]);
  });

  test('removes answer.item when all child items are empty', async () => {
    const responseToClean = response([
      {
        linkId: 'parent',
        answer: [{ valueString: 'p', item: [{ linkId: 'child-a', answer: [{ valueString: '' }] }] }]
      }
    ]);
    await buildForm({ questionnaire: parentQuestionnaire, questionnaireResponse: responseToClean });

    const cleaned = removeEmptyAnswersFromResponse(parentQuestionnaire, responseToClean);

    expect(cleaned.item).toEqual([
      { linkId: 'parent', text: 'Parent', answer: [{ valueString: 'p' }] }
    ]);
  });

  test('keeps the child items of an unanswered question in an answer without a value', async () => {
    const responseToClean = response([
      {
        linkId: 'parent',
        answer: [{ item: [{ linkId: 'child-a', answer: [{ valueString: 'a' }] }] }]
      }
    ]);
    await buildForm({ questionnaire: parentQuestionnaire, questionnaireResponse: responseToClean });

    const cleaned = removeEmptyAnswersFromResponse(parentQuestionnaire, responseToClean);

    expect(cleaned.item).toEqual([
      {
        linkId: 'parent',
        text: 'Parent',
        answer: [{ item: [{ linkId: 'child-a', text: 'Child A', answer: [{ valueString: 'a' }] }] }]
      }
    ]);
  });

  test('removes an unanswered question whose child items are all empty', async () => {
    const responseToClean = response([
      {
        linkId: 'parent',
        answer: [{ item: [{ linkId: 'child-a', answer: [{ valueString: ' ' }] }] }]
      }
    ]);
    await buildForm({ questionnaire: parentQuestionnaire, questionnaireResponse: responseToClean });

    const cleaned = removeEmptyAnswersFromResponse(parentQuestionnaire, responseToClean);

    expect(cleaned.item).toEqual([]);
  });

  test('removes a child item hidden by enableWhen within an answer', async () => {
    const enableWhenQuestionnaire = questionnaire([
      {
        linkId: 'parent',
        text: 'Parent',
        type: 'string',
        item: [
          { linkId: 'child-flag', text: 'Child flag', type: 'boolean' },
          {
            linkId: 'child-specify',
            text: 'Child specify',
            type: 'string',
            enableWhen: [{ question: 'child-flag', operator: '=', answerBoolean: true }]
          }
        ]
      }
    ]);
    // child-specify was filled in while child-flag was true, then child-flag was set to false
    const responseToClean = response([
      {
        linkId: 'parent',
        answer: [
          {
            valueString: 'p',
            item: [
              { linkId: 'child-flag', answer: [{ valueBoolean: false }] },
              { linkId: 'child-specify', answer: [{ valueString: 'stale' }] }
            ]
          }
        ]
      }
    ]);
    await buildForm({
      questionnaire: enableWhenQuestionnaire,
      questionnaireResponse: responseToClean
    });

    const cleaned = removeEmptyAnswersFromResponse(enableWhenQuestionnaire, responseToClean);

    expect(cleaned.item).toEqual([
      {
        linkId: 'parent',
        text: 'Parent',
        answer: [
          {
            valueString: 'p',
            item: [{ linkId: 'child-flag', text: 'Child flag', answer: [{ valueBoolean: false }] }]
          }
        ]
      }
    ]);
  });
});

describe('validation of the child items of a question', () => {
  const requiredChildQuestionnaire = questionnaire([
    {
      linkId: 'parent',
      text: 'Parent',
      type: 'string',
      item: [{ linkId: 'child-a', text: 'Child A', type: 'string', required: true }]
    }
  ]);

  test('a required child item answered within the answer of its parent is valid', async () => {
    const responseToValidate = response([
      {
        linkId: 'parent',
        answer: [
          { valueString: 'p', item: [{ linkId: 'child-a', answer: [{ valueString: 'a' }] }] }
        ]
      }
    ]);
    await buildForm({
      questionnaire: requiredChildQuestionnaire,
      questionnaireResponse: responseToValidate
    });

    expect(validateForm(requiredChildQuestionnaire, responseToValidate)).toEqual({});
  });

  test('a required child item missing from the answer of its parent is invalid, at its location', async () => {
    const responseToValidate = response([{ linkId: 'parent', answer: [{ valueString: 'p' }] }]);
    await buildForm({
      questionnaire: requiredChildQuestionnaire,
      questionnaireResponse: responseToValidate
    });

    const invalidItems = validateForm(requiredChildQuestionnaire, responseToValidate);

    expect(Object.keys(invalidItems)).toEqual(['child-a']);
    expect(invalidItems['child-a'].issue[0].expression).toEqual([
      'QuestionnaireResponse.item[0].answer[0].item[0]'
    ]);
  });

  test('a required child item of an unanswered question is invalid', async () => {
    const responseToValidate = response([]);
    await buildForm({
      questionnaire: requiredChildQuestionnaire,
      questionnaireResponse: responseToValidate
    });

    expect(Object.keys(validateForm(requiredChildQuestionnaire, responseToValidate))).toEqual([
      'child-a'
    ]);
  });

  const requiredParentQuestionnaire = questionnaire([
    {
      linkId: 'parent',
      text: 'Parent',
      type: 'string',
      required: true,
      item: [{ linkId: 'child-a', text: 'Child A', type: 'string' }]
    }
  ]);

  test('a required question whose answer only holds its child items is invalid', async () => {
    const responseToValidate = response([
      {
        linkId: 'parent',
        answer: [{ item: [{ linkId: 'child-a', answer: [{ valueString: 'a' }] }] }]
      }
    ]);
    await buildForm({
      questionnaire: requiredParentQuestionnaire,
      questionnaireResponse: responseToValidate
    });

    expect(Object.keys(validateForm(requiredParentQuestionnaire, responseToValidate))).toEqual([
      'parent'
    ]);
  });

  test('a required question is invalid when only its child item has an initial value', async () => {
    const initialQuestionnaire = questionnaire([
      {
        linkId: 'parent',
        text: 'Parent',
        type: 'string',
        required: true,
        item: [
          { linkId: 'child-a', text: 'Child A', type: 'string', initial: [{ valueString: 'init' }] }
        ]
      }
    ]);
    await buildForm({ questionnaire: initialQuestionnaire });

    const updatableResponse = questionnaireResponseStore.getState().updatableResponse;

    expect(Object.keys(validateForm(initialQuestionnaire, updatableResponse))).toEqual(['parent']);
  });
});

describe('initial values of the child items of a question', () => {
  test('keeps the initial value of a child item of a question without an initial value', async () => {
    const initialQuestionnaire = questionnaire([
      {
        linkId: 'parent',
        text: 'Parent',
        type: 'string',
        item: [
          { linkId: 'child-a', text: 'Child A', type: 'string', initial: [{ valueString: 'init' }] }
        ]
      }
    ]);

    await buildForm({ questionnaire: initialQuestionnaire });

    expect(getUpdatableQrItem('parent')).toEqual({
      linkId: 'parent',
      text: 'Parent',
      answer: [
        { item: [{ linkId: 'child-a', text: 'Child A', answer: [{ valueString: 'init' }] }] }
      ]
    });
  });
});

describe('answerOptionsToggleExpression on a question with child items', () => {
  const optionB = { system: 'http://example.org', code: 'b', display: 'B' };

  // Option B is only available while src is 'yes'
  function toggleChoice(linkId: string, childItems?: QuestionnaireItem[]): QuestionnaireItem {
    return {
      linkId,
      text: linkId,
      type: 'choice',
      answerOption: [
        { valueCoding: { system: 'http://example.org', code: 'a', display: 'A' } },
        { valueCoding: optionB }
      ],
      extension: [
        {
          url: 'http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-answerOptionsToggleExpression',
          extension: [
            { url: 'option', valueCoding: optionB },
            {
              url: 'expression',
              valueExpression: {
                language: 'text/fhirpath',
                expression: "%resource.item.where(linkId='src').answer.value = 'yes'"
              }
            }
          ]
        }
      ],
      ...(childItems && { item: childItems })
    };
  }

  async function updateResponse(update: (response: QuestionnaireResponse) => void) {
    const updatedResponse = structuredClone(
      questionnaireResponseStore.getState().updatableResponse
    );
    update(updatedResponse);
    formUpdateQueueStore.getState().enqueueFormUpdate({ questionnaireResponse: updatedResponse });
    await settle();
  }

  // Answer src with 'yes' first - answers given in the same update as the first toggle evaluation
  // are cleared
  async function buildFormWithSrcYes(toggleQuestionnaire: Questionnaire) {
    await buildForm({
      questionnaire: toggleQuestionnaire,
      questionnaireResponse: response([{ linkId: 'src', answer: [{ valueString: 'yes' }] }])
    });
    await settle();
  }

  async function setSrcToNo() {
    await updateResponse((updatedResponse) => {
      updatedResponse.item!.find((qrItem) => qrItem.linkId === 'src')!.answer = [
        { valueString: 'no' }
      ];
    });
  }

  test('clears the answer of a question with child items, and keeps its child items', async () => {
    await buildFormWithSrcYes(
      questionnaire([
        { linkId: 'src', text: 'Source', type: 'string' },
        toggleChoice('med', [{ linkId: 'dose', text: 'Dose', type: 'string' }])
      ])
    );
    await updateResponse((updatedResponse) => {
      updatedResponse.item!.push({
        linkId: 'med',
        answer: [
          { valueCoding: optionB, item: [{ linkId: 'dose', answer: [{ valueString: '2 puffs' }] }] }
        ]
      });
    });
    expect(getUpdatableQrItem('med')?.answer?.[0]?.valueCoding?.code).toBe('b');

    await setSrcToNo();

    expect(getUpdatableQrItem('med')?.answer).toEqual([
      { item: [{ linkId: 'dose', answer: [{ valueString: '2 puffs' }] }] }
    ]);
  });

  test('clears the answer of a child item nested within the answer of its question', async () => {
    await buildFormWithSrcYes(
      questionnaire([
        { linkId: 'src', text: 'Source', type: 'string' },
        { linkId: 'parent', text: 'Parent', type: 'string', item: [toggleChoice('med')] }
      ])
    );
    await updateResponse((updatedResponse) => {
      updatedResponse.item!.push({
        linkId: 'parent',
        answer: [
          { valueString: 'p', item: [{ linkId: 'med', answer: [{ valueCoding: optionB }] }] }
        ]
      });
    });
    expect(getUpdatableQrItem('parent')?.answer?.[0]?.item?.[0]?.linkId).toBe('med');

    await setSrcToNo();

    expect(getUpdatableQrItem('parent')?.answer).toEqual([{ valueString: 'p' }]);
  });
});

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

import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { configure, fireEvent, render, waitFor } from '@testing-library/react';
import type { Questionnaire, QuestionnaireResponse, QuestionnaireResponseItem } from 'fhir/r4';
import React from 'react';

// react-markdown, react-dnd and react-dnd-html5-backend are ESM-only and cannot be transformed by ts-jest
jest.mock('react-markdown', () => ({
  __esModule: true,
  default: (props: { children?: React.ReactNode }) => <>{props.children}</>
}));
jest.mock('react-dnd', () => ({
  __esModule: true,
  useDrop: () => [{ isOver: false, canDrop: false }, jest.fn()]
}));
jest.mock('react-dnd-html5-backend', () => ({
  __esModule: true,
  NativeTypes: { FILE: '__NATIVE_FILE__' }
}));

// nanoid is mocked to a constant globally - ids of repeat group instances must be distinct here
jest.mock('nanoid', () => {
  let count = 0;
  return { nanoid: () => `id-${++count}` };
});

import SmartFormsRenderer from '../components/Renderer/SmartFormsRenderer';
import { questionnaireResponseStore, questionnaireStore } from '../stores';
import { formUpdateQueueStore } from '../stores/formUpdateQueueStore';

// A removed instance stays in the DOM until its exit transition ends, which is slow on a busy machine
configure({ asyncUtilTimeout: 15000 });
jest.setTimeout(60000);

global.ResizeObserver =
  global.ResizeObserver ||
  class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };

// jsdom does not implement matchMedia, required by MUI useMediaQuery
window.matchMedia =
  window.matchMedia ||
  ((query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: jest.fn(),
      removeListener: jest.fn(),
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn()
    }) as unknown as MediaQueryList);

// See issue #2270
const questionnaire: Questionnaire = {
  resourceType: 'Questionnaire',
  id: 'repeat-group-enablewhen-remove',
  status: 'draft',
  item: [
    {
      linkId: 'meds',
      type: 'group',
      text: 'Medications',
      repeats: true,
      item: [
        { linkId: 'taking', type: 'string', text: 'Taking it now?' },
        {
          linkId: 'since',
          type: 'string',
          text: 'Since when?',
          enableWhen: [{ question: 'taking', operator: '=', answerString: 'yes' }]
        }
      ]
    }
  ]
};

function inputs(container: HTMLElement, linkId: string) {
  return Array.from(
    container.querySelectorAll<HTMLInputElement>(
      `[data-linkid="${linkId}"] input, [data-linkid="${linkId}"] textarea:not([aria-hidden])`
    )
  );
}

function buttons(container: HTMLElement, name: RegExp) {
  return Array.from(container.querySelectorAll('button')).filter((button) =>
    name.test(`${button.getAttribute('aria-label') ?? ''} ${button.textContent ?? ''}`)
  );
}

async function answerTaking(container: HTMLElement, index: number, value: string) {
  fireEvent.change(inputs(container, 'taking')[index], { target: { value } });
  // The field saves its answer after a debounce
  await waitFor(() =>
    expect(
      questionnaireStore.getState().enableWhenItems.repeatItems['since'].linked[0].answers[index]
    ).toMatchObject({ valueString: value })
  );
}

async function addItem(container: HTMLElement, expectedCount: number) {
  fireEvent.click(buttons(container, /add item/i)[0]);
  await waitFor(() => expect(inputs(container, 'taking')).toHaveLength(expectedCount));
}

async function removeItem(container: HTMLElement, index: number, expectedCount: number) {
  fireEvent.click(buttons(container, /remove item/i)[index]);
  await waitFor(() => expect(inputs(container, 'taking')).toHaveLength(expectedCount));
}

describe('enableWhen inside a repeating group after an instance is removed', () => {
  let container: HTMLElement;

  beforeEach(async () => {
    ({ container } = render(<SmartFormsRenderer questionnaire={questionnaire} />));
    await waitFor(() => expect(inputs(container, 'taking')).toHaveLength(1));
  });

  test('removing the first instance keeps the state of the remaining instance', async () => {
    await answerTaking(container, 0, 'yes');
    await waitFor(() => expect(inputs(container, 'since')).toHaveLength(1));
    await addItem(container, 2);
    await answerTaking(container, 1, 'no');

    await removeItem(container, 0, 1);

    expect(inputs(container, 'taking')[0].value).toBe('no');
    await waitFor(() => expect(inputs(container, 'since')).toHaveLength(0));
  });

  test('an instance added after removing the last one starts without its state', async () => {
    await answerTaking(container, 0, 'no');
    await addItem(container, 2);
    await answerTaking(container, 1, 'yes');
    await waitFor(() => expect(inputs(container, 'since')).toHaveLength(1));

    await removeItem(container, 1, 1);
    await addItem(container, 2);

    expect(inputs(container, 'taking')[1].value).toBe('');
    expect(inputs(container, 'since')).toHaveLength(0);
  });

  test('removing the only instance clears its state', async () => {
    await answerTaking(container, 0, 'yes');
    await waitFor(() => expect(inputs(container, 'since')).toHaveLength(1));

    await removeItem(container, 0, 1);

    await waitFor(() => expect(inputs(container, 'taking')[0].value).toBe(''));
    expect(inputs(container, 'since')).toHaveLength(0);
  });
});

// See issue #2288
const createExpressionQuestionnaire = (condition: string): Questionnaire => ({
  resourceType: 'Questionnaire',
  id: 'repeat-group-enablewhenexpression-remove',
  status: 'draft',
  item: [
    {
      linkId: 'meds',
      type: 'group',
      text: 'Medications',
      repeats: true,
      item: [
        { linkId: 'taking', type: 'string', text: 'Taking it now?' },
        {
          linkId: 'since',
          type: 'string',
          text: 'Since when?',
          extension: [
            {
              url: 'http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-enableWhenExpression',
              valueExpression: {
                language: 'text/fhirpath',
                expression: `%resource.item.where(linkId='taking').answer.value${condition}`
              }
            }
          ]
        }
      ]
    }
  ]
});

const expressionQuestionnaire = createExpressionQuestionnaire(" = 'yes'");

describe('enableWhenExpression inside a repeating group after an instance is removed', () => {
  test('removing the only instance clears its state', async () => {
    const { container } = render(<SmartFormsRenderer questionnaire={expressionQuestionnaire} />);
    await waitFor(() => expect(inputs(container, 'taking')).toHaveLength(1));
    expect(inputs(container, 'since')).toHaveLength(0);

    fireEvent.change(inputs(container, 'taking')[0], { target: { value: 'yes' } });
    await waitFor(() => expect(inputs(container, 'since')).toHaveLength(1));

    await removeItem(container, 0, 1);

    await waitFor(() => expect(inputs(container, 'taking')[0].value).toBe(''));
    await waitFor(() => expect(inputs(container, 'since')).toHaveLength(0));

    // The new instance is still evaluated against its own answers
    fireEvent.change(inputs(container, 'taking')[0], { target: { value: 'yes' } });
    await waitFor(() => expect(inputs(container, 'since')).toHaveLength(1));
  });

  test('removing the only instance while another update is in progress clears its state', async () => {
    const { container } = render(<SmartFormsRenderer questionnaire={expressionQuestionnaire} />);
    await waitFor(() => expect(inputs(container, 'taking')).toHaveLength(1));

    fireEvent.change(inputs(container, 'taking')[0], { target: { value: 'yes' } });
    await waitFor(() => expect(inputs(container, 'since')).toHaveLength(1));
    await waitFor(() => expect(formUpdateQueueStore.getState().isProcessing).toBe(false));

    // Keep the queue busy, so the removal is queued behind an update that still has the instance
    formUpdateQueueStore.getState().enqueueFormUpdate({
      questionnaireResponse: questionnaireResponseStore.getState().updatableResponse
    });
    expect(formUpdateQueueStore.getState().isProcessing).toBe(true);
    fireEvent.click(buttons(container, /remove item/i)[0]);
    expect(formUpdateQueueStore.getState().queue).toHaveLength(2);

    await waitFor(() => expect(inputs(container, 'taking')[0].value).toBe(''));
    await waitFor(() => expect(formUpdateQueueStore.getState().queue).toHaveLength(0));
    await waitFor(() => expect(inputs(container, 'since')).toHaveLength(0));
  });

  test('a blank instance stays enabled by an expression that is true without answers', async () => {
    const { container } = render(
      <SmartFormsRenderer questionnaire={createExpressionQuestionnaire('.empty()')} />
    );
    await waitFor(() => expect(inputs(container, 'since')).toHaveLength(1));

    fireEvent.change(inputs(container, 'taking')[0], { target: { value: 'yes' } });
    await waitFor(() => expect(inputs(container, 'since')).toHaveLength(0));

    await addItem(container, 2);
    await waitFor(() => expect(inputs(container, 'since')).toHaveLength(1));

    // Updating the first instance evaluates the expressions again
    fireEvent.change(inputs(container, 'taking')[0], { target: { value: 'no' } });
    await waitFor(() =>
      expect(
        questionnaireResponseStore.getState().updatableResponse.item?.[0].item?.[0].answer
      ).toEqual([{ valueString: 'no' }])
    );
    await waitFor(() => expect(formUpdateQueueStore.getState().isProcessing).toBe(false));
    expect(inputs(container, 'since')).toHaveLength(1);
  });
});

// See issue #2292
describe('enableWhen inside a repeating group when the form opens with answers', () => {
  const createRowsQuestionnaire = (withInitial: boolean): Questionnaire => {
    const initial = withInitial ? { initial: [{ valueString: 'yes' }] } : {};
    const enableWhen = ['q1', 'q2'].map((question) => ({
      question,
      operator: '=' as const,
      answerString: 'yes'
    }));

    return {
      resourceType: 'Questionnaire',
      id: 'repeat-group-enablewhen-load',
      status: 'draft',
      item: [
        {
          linkId: 'row',
          type: 'group',
          text: 'Row',
          repeats: true,
          item: [
            { linkId: 'q1', type: 'string', text: 'Q1', ...initial },
            { linkId: 'q2', type: 'string', text: 'Q2', ...initial },
            {
              linkId: 'any-target',
              type: 'string',
              text: 'Any',
              enableBehavior: 'any',
              enableWhen
            },
            {
              linkId: 'all-target',
              type: 'string',
              text: 'All',
              enableBehavior: 'all',
              enableWhen
            }
          ]
        }
      ]
    };
  };

  const createRow = (answers: Record<string, string>): QuestionnaireResponseItem => ({
    linkId: 'row',
    item: Object.entries(answers).map(([linkId, valueString]) => ({
      linkId,
      answer: [{ valueString }]
    }))
  });

  test('initial values enable the items of the row', async () => {
    const { container } = render(
      <SmartFormsRenderer questionnaire={createRowsQuestionnaire(true)} />
    );

    await waitFor(() => expect(inputs(container, 'q1')[0]?.value).toBe('yes'));
    await waitFor(() => expect(inputs(container, 'any-target')).toHaveLength(1));
    expect(inputs(container, 'all-target')).toHaveLength(1);
  });

  test('each row of a saved response is evaluated against its own answers', async () => {
    const savedResponse: QuestionnaireResponse = {
      resourceType: 'QuestionnaireResponse',
      status: 'in-progress',
      item: [
        createRow({ q1: 'no', q2: 'no' }),
        createRow({ q1: 'yes' }),
        createRow({ q1: 'yes', q2: 'yes' })
      ]
    };
    const { container } = render(
      <SmartFormsRenderer
        questionnaire={createRowsQuestionnaire(false)}
        questionnaireResponse={savedResponse}
      />
    );

    await waitFor(() => expect(inputs(container, 'q1')).toHaveLength(3));
    await waitFor(() => expect(inputs(container, 'any-target')).toHaveLength(2));
    expect(inputs(container, 'all-target')).toHaveLength(1);

    const { repeatItems } = questionnaireStore.getState().enableWhenItems;
    expect(repeatItems['any-target'].enabledIndexes).toEqual([false, true, true]);
    expect(repeatItems['all-target'].enabledIndexes).toEqual([false, false, true]);

    // The state of the remaining rows still follows them after the first row is removed
    fireEvent.click(buttons(container, /remove item/i)[0]);
    await waitFor(() => expect(inputs(container, 'q1')).toHaveLength(2));
    expect(inputs(container, 'any-target')).toHaveLength(2);
    expect(inputs(container, 'all-target')).toHaveLength(1);
  });

  test('a group nested in another repeating group does not take the state of other outer rows', async () => {
    const createOuterRow = (q1: string): QuestionnaireResponseItem => ({
      linkId: 'outer',
      item: [createRow({ q1 })]
    });
    const { item: rowItems, ...rest } = createRowsQuestionnaire(false);
    const { container } = render(
      <SmartFormsRenderer
        questionnaire={{
          ...rest,
          item: [{ linkId: 'outer', type: 'group', text: 'Outer', repeats: true, item: rowItems }]
        }}
        questionnaireResponse={{
          resourceType: 'QuestionnaireResponse',
          status: 'in-progress',
          item: [createOuterRow('yes'), createOuterRow('no')]
        }}
      />
    );

    await waitFor(() =>
      expect(inputs(container, 'q1').map((input) => input.value)).toEqual(['yes', 'no'])
    );
    expect(inputs(container, 'any-target')).toHaveLength(0);
  });
});

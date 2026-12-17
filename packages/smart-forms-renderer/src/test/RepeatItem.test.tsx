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

import { describe, expect, jest, test } from '@jest/globals';
import { configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Questionnaire, QuestionnaireResponse } from 'fhir/r4';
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

// nanoid is mocked to a constant globally - ids must be distinct here, including the ids of
// calculated answers, which change with every new value
jest.mock('nanoid', () => {
  let count = 0;
  return { nanoid: () => `id-${++count}` };
});

import SmartFormsRenderer from '../components/Renderer/SmartFormsRenderer';
import { questionnaireResponseStore } from '../stores';

// The whole form renders for each test, which is slow when the full suite runs in parallel.
configure({ asyncUtilTimeout: 5000 });
jest.setTimeout(30000);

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

const calculatedFromSource = [
  {
    url: 'http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-calculatedExpression',
    valueExpression: {
      language: 'text/fhirpath',
      expression: "%resource.item.where(linkId='source').answer.value"
    }
  }
];

const questionnaire: Questionnaire = {
  resourceType: 'Questionnaire',
  status: 'draft',
  item: [
    { linkId: 'source', type: 'string', text: 'Source' },
    {
      linkId: 'calc-repeat',
      type: 'string',
      text: 'Calculated repeat question',
      repeats: true,
      readOnly: true,
      extension: calculatedFromSource
    },
    {
      linkId: 'editable-calc-repeat',
      type: 'string',
      text: 'Editable calculated repeat question',
      repeats: true,
      extension: calculatedFromSource
    },
    { linkId: 'repeat-question', type: 'string', text: 'Repeat question', repeats: true }
  ]
};

function inputsOf(linkId: string): (HTMLInputElement | HTMLTextAreaElement)[] {
  return Array.from(
    document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      `[data-linkid="${linkId}"] input, [data-linkid="${linkId}"] textarea:not([aria-hidden])`
    )
  );
}

function inputValues(linkId: string): string[] {
  return inputsOf(linkId).map((input) => input.value);
}

function typeInto(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
}

// Every repeat question has an "Add Item" button - take the first one after the given element
function addItemButtonAfter(element: Element): HTMLElement {
  const button = screen
    .getAllByRole('button', { name: /add item/i })
    .find((button) => element.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING);
  if (!button) {
    throw new Error('No "Add Item" button found');
  }
  return button;
}

// The tooltip's wrapper span has the same label, so take the buttons themselves
function removeButtonsOf(linkId: string): HTMLButtonElement[] {
  const box = document.querySelector<HTMLElement>(
    `[data-test="q-item-repeat-box"][data-linkid="${linkId}"]`
  );
  if (!box) {
    throw new Error(`No repeat item ${linkId}`);
  }
  return within(box)
    .getAllByRole('button', { name: /remove item/i })
    .filter((element): element is HTMLButtonElement => element instanceof HTMLButtonElement);
}

function storeAnswerIds(linkId: string): (string | undefined)[] {
  const item = questionnaireResponseStore
    .getState()
    .updatableResponse.item?.find((item) => item.linkId === linkId);
  return item?.answer?.map((answer) => answer.id) ?? [];
}

// Fill in a RepeatItem's rows one at a time, adding a row for each value after the first
async function fillRows(linkId: string, values: string[], startIndex = 0) {
  for (const [offset, value] of values.entries()) {
    const index = startIndex + offset;
    if (index > 0) {
      fireEvent.click(addItemButtonAfter(inputsOf(linkId)[index - 1]));
      await waitFor(() => expect(inputsOf(linkId)).toHaveLength(index + 1));
    }
    const answersBefore = storeStrings(linkId).length;
    typeInto(inputsOf(linkId)[index], value);
    await waitFor(() => expect(storeStrings(linkId)).toHaveLength(answersBefore + 1));
  }
}

function storeStrings(linkId: string): string[] {
  const item = questionnaireResponseStore
    .getState()
    .updatableResponse.item?.find((item) => item.linkId === linkId);
  return item?.answer?.map((answer) => answer.valueString ?? '') ?? [];
}

describe('RepeatItem', () => {
  test('a RepeatItem shows its calculated answers each time the source changes', async () => {
    render(<SmartFormsRenderer questionnaire={questionnaire} />);
    await waitFor(() => expect(inputsOf('source')).toHaveLength(1));

    typeInto(inputsOf('source')[0], 'abc');
    await waitFor(() => expect(storeStrings('calc-repeat')).toEqual(['abc']));
    await waitFor(() => expect(inputValues('calc-repeat')).toEqual(['abc']));

    typeInto(inputsOf('source')[0], 'xyz');
    await waitFor(() => expect(storeStrings('calc-repeat')).toEqual(['xyz']));
    await waitFor(() => expect(inputValues('calc-repeat')).toEqual(['xyz']));
  });

  test('adding to a RepeatItem keeps its calculated answer', async () => {
    render(<SmartFormsRenderer questionnaire={questionnaire} />);
    await waitFor(() => expect(inputsOf('source')).toHaveLength(1));

    typeInto(inputsOf('source')[0], 'abc');
    await waitFor(() => expect(inputValues('editable-calc-repeat')).toEqual(['abc']));

    fireEvent.click(addItemButtonAfter(inputsOf('editable-calc-repeat')[0]));
    await waitFor(() => expect(inputsOf('editable-calc-repeat')).toHaveLength(2));

    typeInto(inputsOf('editable-calc-repeat')[1], 'mine');
    await waitFor(() => expect(storeStrings('editable-calc-repeat')).toEqual(['abc', 'mine']));
    expect(inputValues('editable-calc-repeat')).toEqual(['abc', 'mine']);
  });

  test('blank RepeatItem rows stay when another item changes the response', async () => {
    render(<SmartFormsRenderer questionnaire={questionnaire} />);
    await waitFor(() => expect(inputsOf('repeat-question')).toHaveLength(1));

    typeInto(inputsOf('repeat-question')[0], 'a');
    await waitFor(() => expect(storeStrings('repeat-question')).toEqual(['a']));

    fireEvent.click(addItemButtonAfter(inputsOf('repeat-question')[0]));
    await waitFor(() => expect(inputsOf('repeat-question')).toHaveLength(2));
    typeInto(inputsOf('repeat-question')[1], 'b');
    await waitFor(() => expect(storeStrings('repeat-question')).toEqual(['a', 'b']));

    // A cleared row stays as a blank row
    typeInto(inputsOf('repeat-question')[0], '');
    await waitFor(() => expect(storeStrings('repeat-question')).toEqual(['b']));
    expect(inputValues('repeat-question')).toEqual(['', 'b']);

    // An added row is blank until it is filled in
    fireEvent.click(addItemButtonAfter(inputsOf('repeat-question')[1]));
    await waitFor(() => expect(inputValues('repeat-question')).toEqual(['', 'b', '']));

    // Another item changes the response - the blank rows are still there
    typeInto(inputsOf('source')[0], 'abc');
    await waitFor(() => expect(storeStrings('calc-repeat')).toEqual(['abc']));
    expect(inputValues('repeat-question')).toEqual(['', 'b', '']);
    expect(storeStrings('repeat-question')).toEqual(['b']);
  });

  test('clearing RepeatItem rows in quick succession keeps every cleared row blank', async () => {
    render(<SmartFormsRenderer questionnaire={questionnaire} />);
    await waitFor(() => expect(inputsOf('repeat-question')).toHaveLength(1));

    for (const [index, value] of ['a', 'b', 'c'].entries()) {
      if (index > 0) {
        fireEvent.click(addItemButtonAfter(inputsOf('repeat-question')[index - 1]));
        await waitFor(() => expect(inputsOf('repeat-question')).toHaveLength(index + 1));
      }
      typeInto(inputsOf('repeat-question')[index], value);
      await waitFor(() => expect(storeStrings('repeat-question')).toHaveLength(index + 1));
    }

    // Both changes are sent after the field's debounce, by handlers created before either was processed
    fireEvent.change(inputsOf('repeat-question')[0], { target: { value: '' } });
    fireEvent.change(inputsOf('repeat-question')[1], { target: { value: '' } });

    await waitFor(() => expect(storeStrings('repeat-question')).toEqual(['c']));
    expect(inputValues('repeat-question')).toEqual(['', '', 'c']);

    // Another item changes the response - both cleared rows are still blank rows
    typeInto(inputsOf('source')[0], 'abc');
    await waitFor(() => expect(storeStrings('calc-repeat')).toEqual(['abc']));
    expect(inputValues('repeat-question')).toEqual(['', '', 'c']);
    expect(storeStrings('repeat-question')).toEqual(['c']);
  });

  test('blank RepeatItem rows are dropped when a calculation replaces the answers', async () => {
    render(<SmartFormsRenderer questionnaire={questionnaire} />);
    await waitFor(() => expect(inputsOf('source')).toHaveLength(1));

    typeInto(inputsOf('source')[0], 'abc');
    await waitFor(() => expect(inputValues('editable-calc-repeat')).toEqual(['abc']));

    for (const [index, value] of ['1', '2', '3'].entries()) {
      fireEvent.click(addItemButtonAfter(inputsOf('editable-calc-repeat')[index]));
      await waitFor(() => expect(inputsOf('editable-calc-repeat')).toHaveLength(index + 2));
      typeInto(inputsOf('editable-calc-repeat')[index + 1], value);
      await waitFor(() => expect(storeStrings('editable-calc-repeat')).toHaveLength(index + 2));
    }

    typeInto(inputsOf('editable-calc-repeat')[2], '');
    await waitFor(() => expect(storeStrings('editable-calc-repeat')).toEqual(['abc', '1', '3']));
    expect(inputValues('editable-calc-repeat')).toEqual(['abc', '1', '', '3']);

    typeInto(inputsOf('source')[0], 'xyz');
    await waitFor(() => expect(storeStrings('editable-calc-repeat')).toEqual(['xyz']));
    await waitFor(() => expect(inputValues('editable-calc-repeat')).toEqual(['xyz']));
  });

  test('removing RepeatItem rows removes their answers and keeps the other rows', async () => {
    render(<SmartFormsRenderer questionnaire={questionnaire} />);
    await waitFor(() => expect(inputsOf('repeat-question')).toHaveLength(1));
    await fillRows('repeat-question', ['a', 'b', 'c']);

    // Add a blank row at the end
    fireEvent.click(addItemButtonAfter(inputsOf('repeat-question')[2]));
    await waitFor(() => expect(inputValues('repeat-question')).toEqual(['a', 'b', 'c', '']));

    // Remove a row with a value
    fireEvent.click(removeButtonsOf('repeat-question')[1]);
    await waitFor(() => expect(storeStrings('repeat-question')).toEqual(['a', 'c']));
    await waitFor(() => expect(inputValues('repeat-question')).toEqual(['a', 'c', '']));

    // Remove the blank row - the response does not change
    fireEvent.click(removeButtonsOf('repeat-question')[2]);
    await waitFor(() => expect(inputValues('repeat-question')).toEqual(['a', 'c']));
    expect(storeStrings('repeat-question')).toEqual(['a', 'c']);

    // Remove the rest - one blank row is left, and the last one cannot be removed
    fireEvent.click(removeButtonsOf('repeat-question')[0]);
    await waitFor(() => expect(inputValues('repeat-question')).toEqual(['c']));
    expect(removeButtonsOf('repeat-question')[0].disabled).toBe(true);
    expect(storeStrings('repeat-question')).toEqual(['c']);
  });

  test('editing a calculated RepeatItem answer keeps it in place with the other answers', async () => {
    render(<SmartFormsRenderer questionnaire={questionnaire} />);
    await waitFor(() => expect(inputsOf('source')).toHaveLength(1));

    typeInto(inputsOf('source')[0], 'abc');
    await waitFor(() => expect(inputValues('editable-calc-repeat')).toEqual(['abc']));
    await fillRows('editable-calc-repeat', ['mine'], 1);
    const [calculatedId, mineId] = storeAnswerIds('editable-calc-repeat');
    expect(calculatedId).toMatch(/calculatedExpression/);

    typeInto(inputsOf('editable-calc-repeat')[0], 'abc edited');
    await waitFor(() =>
      expect(storeStrings('editable-calc-repeat')).toEqual(['abc edited', 'mine'])
    );
    // The row is remounted under its new id - wait for the old one to finish animating out
    await waitFor(() =>
      expect(inputValues('editable-calc-repeat')).toEqual(['abc edited', 'mine'])
    );

    // The edited answer is no longer the calculated one - it has a new id; the other keeps its id
    const [editedId, mineIdAfter] = storeAnswerIds('editable-calc-repeat');
    expect(editedId).not.toBe(calculatedId);
    expect(editedId).not.toMatch(/calculatedExpression/);
    expect(mineIdAfter).toBe(mineId);
  });

  test('a RepeatItem loaded from a saved response can be cleared, added to and filled in', async () => {
    const savedResponse: QuestionnaireResponse = {
      resourceType: 'QuestionnaireResponse',
      status: 'in-progress',
      item: [
        {
          linkId: 'repeat-question',
          answer: [{ valueString: 'a' }, { valueString: 'b' }, { valueString: 'c' }]
        }
      ]
    };

    render(
      <SmartFormsRenderer questionnaire={questionnaire} questionnaireResponse={savedResponse} />
    );
    await waitFor(() => expect(inputValues('repeat-question')).toEqual(['a', 'b', 'c']));

    typeInto(inputsOf('repeat-question')[1], '');
    await waitFor(() => expect(storeStrings('repeat-question')).toEqual(['a', 'c']));
    expect(inputValues('repeat-question')).toEqual(['a', '', 'c']);

    await fillRows('repeat-question', ['d'], 3);
    expect(storeStrings('repeat-question')).toEqual(['a', 'c', 'd']);
    expect(inputValues('repeat-question')).toEqual(['a', '', 'c', 'd']);

    // Another item changes the response - the rows are unchanged
    typeInto(inputsOf('source')[0], 'abc');
    await waitFor(() => expect(storeStrings('calc-repeat')).toEqual(['abc']));
    expect(inputValues('repeat-question')).toEqual(['a', '', 'c', 'd']);
    expect(storeStrings('repeat-question')).toEqual(['a', 'c', 'd']);
  });
});

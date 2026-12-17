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
import { configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

// nanoid is mocked to a constant globally - ids must be distinct here, including the ids of
// gtable rows and calculated answers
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

const gtableControl = [
  {
    url: 'http://hl7.org/fhir/StructureDefinition/questionnaire-itemControl',
    valueCodeableConcept: {
      coding: [{ system: 'http://hl7.org/fhir/questionnaire-item-control', code: 'gtable' }]
    }
  }
];

const questionnaire: Questionnaire = {
  resourceType: 'Questionnaire',
  status: 'draft',
  item: [
    { linkId: 'source', type: 'string', text: 'Source' },
    {
      linkId: 'table',
      type: 'group',
      text: 'Table',
      repeats: true,
      extension: gtableControl,
      item: [
        { linkId: 'note', type: 'string', text: 'Note' },
        {
          linkId: 'calc-in-table',
          type: 'string',
          text: 'Calculated',
          readOnly: true,
          extension: calculatedFromSource
        },
        {
          linkId: 'editable-calc-in-table',
          type: 'string',
          text: 'Editable calculated',
          extension: calculatedFromSource
        }
      ]
    },
    {
      linkId: 'single-table',
      type: 'group',
      text: 'Single table',
      extension: gtableControl,
      item: [
        { linkId: 'single-note', type: 'string', text: 'Single note' },
        {
          linkId: 'single-calc',
          type: 'string',
          text: 'Single calculated',
          readOnly: true,
          extension: calculatedFromSource
        }
      ]
    },
    { linkId: 'other', type: 'string', text: 'Other' }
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

function addRowButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: /add row/i }) as HTMLButtonElement;
}

// The tooltip's wrapper span has the same label, so take the buttons themselves
function removeButtons(): HTMLButtonElement[] {
  return screen
    .getAllByRole('button', { name: /remove item/i })
    .filter((element): element is HTMLButtonElement => element instanceof HTMLButtonElement);
}

function selectRowCheckboxes(): HTMLInputElement[] {
  return screen.getAllByLabelText('Select row Table') as HTMLInputElement[];
}

function selectAllCheckbox(): HTMLInputElement {
  return screen.getByLabelText('Select all rows in Table') as HTMLInputElement;
}

function storeItem(linkId: string): QuestionnaireResponseItem | undefined {
  return questionnaireResponseStore
    .getState()
    .updatableResponse.item?.find((item) => item.linkId === linkId);
}

function storeRows(): QuestionnaireResponseItem[] {
  return (
    questionnaireResponseStore
      .getState()
      .updatableResponse.item?.filter((item) => item.linkId === 'table') ?? []
  );
}

// The value of the given child item in each row in the store, '' if it has none
function storeValues(linkId: string): string[] {
  return storeRows().map(
    (row) => row.item?.find((item) => item.linkId === linkId)?.answer?.[0]?.valueString ?? ''
  );
}

// Wait for an answer to be in the store, so the next change is not built from a response without it
async function typeAndWait(linkId: string, value: string) {
  typeInto(inputsOf(linkId)[0], value);
  await waitFor(() => expect(storeItem(linkId)?.answer?.[0]?.valueString).toBe(value));
}

// Fill in the note of each row, adding a row for each value after the first
async function fillNotes(values: string[]) {
  for (const [index, value] of values.entries()) {
    if (index > 0) {
      fireEvent.click(addRowButton());
      await waitFor(() => expect(inputsOf('note')).toHaveLength(index + 1));
    }
    typeInto(inputsOf('note')[index], value);
    await waitFor(() => expect(storeValues('note')).toEqual(values.slice(0, index + 1)));
  }
}

async function renderForm(questionnaireResponse?: QuestionnaireResponse) {
  render(
    <SmartFormsRenderer
      questionnaire={questionnaire}
      {...(questionnaireResponse && { questionnaireResponse })}
    />
  );
  await waitFor(() => expect(inputsOf('source')).toHaveLength(1));
}

describe('GroupTable', () => {
  test('a row shows its calculated answers each time the source changes, and keeps them when edited', async () => {
    await renderForm();

    await fillNotes(['first', 'second']);
    const ids = storeRows().map((row) => row.id);

    typeInto(inputsOf('source')[0], 'abc');
    await waitFor(() => expect(inputValues('calc-in-table')).toEqual(['abc', 'abc']));
    expect(storeValues('editable-calc-in-table')).toEqual(['abc', 'abc']);

    typeInto(inputsOf('note')[1], 'second edited');
    await waitFor(() => expect(storeValues('note')).toEqual(['first', 'second edited']));
    expect(storeValues('calc-in-table')).toEqual(['abc', 'abc']);
    expect(inputValues('calc-in-table')).toEqual(['abc', 'abc']);

    typeInto(inputsOf('source')[0], 'xyz');
    await waitFor(() => expect(inputValues('calc-in-table')).toEqual(['xyz', 'xyz']));
    expect(storeValues('note')).toEqual(['first', 'second edited']);
    expect(storeRows().map((row) => row.id)).toEqual(ids);
  });

  test('a row added after the source changed gets the value once it is filled in', async () => {
    await renderForm();

    await typeAndWait('source', 'abc');
    await fillNotes(['first']);
    await waitFor(() => expect(inputValues('calc-in-table')).toEqual(['abc']));

    fireEvent.click(addRowButton());
    await waitFor(() => expect(inputsOf('note')).toHaveLength(2));
    expect(inputValues('calc-in-table')).toEqual(['abc', '']);

    typeInto(inputsOf('note')[1], 'second');
    await waitFor(() => expect(inputValues('calc-in-table')).toEqual(['abc', 'abc']));
    expect(storeValues('calc-in-table')).toEqual(['abc', 'abc']);
  });

  test('a cleared editable calculated answer stays cleared until the value changes', async () => {
    await renderForm();

    await fillNotes(['first']);
    typeInto(inputsOf('source')[0], 'abc');
    await waitFor(() => expect(storeValues('editable-calc-in-table')).toEqual(['abc']));

    typeInto(inputsOf('editable-calc-in-table')[0], '');
    await waitFor(() => expect(storeValues('editable-calc-in-table')).toEqual(['']));
    await typeAndWait('other', 'something');
    expect(storeValues('editable-calc-in-table')).toEqual(['']);
    expect(inputValues('editable-calc-in-table')).toEqual(['']);

    typeInto(inputsOf('source')[0], 'xyz');
    await waitFor(() => expect(inputValues('editable-calc-in-table')).toEqual(['xyz']));
  });

  test('an unselected row is left out of the response, gets changed calculated values and comes back when selected', async () => {
    await renderForm();

    await fillNotes(['first', 'second']);
    typeInto(inputsOf('source')[0], 'abc');
    await waitFor(() => expect(storeValues('calc-in-table')).toEqual(['abc', 'abc']));
    const secondId = storeRows()[1].id;

    fireEvent.click(selectRowCheckboxes()[1]);
    await waitFor(() => expect(storeValues('note')).toEqual(['first']));
    expect(selectRowCheckboxes().map((checkbox) => checkbox.checked)).toEqual([true, false]);
    expect(inputValues('note')).toEqual(['first', 'second']);

    // The unselected row shows the changed value, though it is not in the response
    typeInto(inputsOf('source')[0], 'xyz');
    await waitFor(() => expect(inputValues('calc-in-table')).toEqual(['xyz', 'xyz']));
    expect(inputValues('editable-calc-in-table')).toEqual(['xyz', 'xyz']);
    expect(storeValues('note')).toEqual(['first']);

    // An edit to the unselected row is kept, but not put in the response
    typeInto(inputsOf('note')[1], 'second edited');
    await waitFor(() => expect(inputValues('note')).toEqual(['first', 'second edited']));
    await typeAndWait('other', 'something');
    expect(storeValues('note')).toEqual(['first']);

    fireEvent.click(selectRowCheckboxes()[1]);
    await waitFor(() => expect(storeValues('note')).toEqual(['first', 'second edited']));
    expect(storeValues('calc-in-table')).toEqual(['xyz', 'xyz']);
    expect(storeRows()[1].id).toBe(secondId);
  });

  test('select all unselects every row and selects them again, keeping their content', async () => {
    await renderForm();

    await fillNotes(['first', 'second']);

    fireEvent.click(selectAllCheckbox());
    await waitFor(() => expect(storeRows()).toEqual([]));
    expect(inputValues('note')).toEqual(['first', 'second']);
    expect(selectRowCheckboxes().map((checkbox) => checkbox.checked)).toEqual([false, false]);

    fireEvent.click(selectAllCheckbox());
    await waitFor(() => expect(storeValues('note')).toEqual(['first', 'second']));
    expect(selectRowCheckboxes().map((checkbox) => checkbox.checked)).toEqual([true, true]);
  });

  test('edits to two rows in quick succession are both kept', async () => {
    await renderForm();

    await fillNotes(['first', 'second']);

    typeInto(inputsOf('note')[0], 'first edited');
    typeInto(inputsOf('note')[1], 'second edited');
    await waitFor(() => expect(storeValues('note')).toEqual(['first edited', 'second edited']));
    expect(inputValues('note')).toEqual(['first edited', 'second edited']);
  });

  test('a row can be removed', async () => {
    await renderForm();

    await fillNotes(['first', 'second', 'third']);

    fireEvent.click(removeButtons()[1]);
    await waitFor(() => expect(storeValues('note')).toEqual(['first', 'third']));
    expect(inputValues('note')).toEqual(['first', 'third']);
  });

  test('a non-repeating gtable shows its calculated answer and keeps its row when first filled in', async () => {
    await renderForm();

    await typeAndWait('source', 'abc');
    const noteInput = inputsOf('single-note')[0];
    typeInto(noteInput, 'single');
    await waitFor(() =>
      expect(storeItem('single-table')?.item?.map((item) => item.linkId)).toEqual([
        'single-note',
        'single-calc'
      ])
    );
    await waitFor(() => expect(inputValues('single-calc')).toEqual(['abc']));

    // The same row, not a remounted one
    expect(inputsOf('single-note')[0]).toBe(noteInput);
    expect(storeItem('single-table')?.id).toBeUndefined();

    typeInto(inputsOf('source')[0], 'xyz');
    await waitFor(() => expect(inputValues('single-calc')).toEqual(['xyz']));
  });

  test('a GroupTable loaded from a saved response can be edited, added to and removed from', async () => {
    await renderForm({
      resourceType: 'QuestionnaireResponse',
      status: 'in-progress',
      item: [
        { linkId: 'source', answer: [{ valueString: 'abc' }] },
        {
          linkId: 'table',
          item: [
            { linkId: 'note', answer: [{ valueString: 'saved 1' }] },
            { linkId: 'calc-in-table', answer: [{ valueString: 'abc' }] }
          ]
        },
        {
          linkId: 'table',
          item: [
            { linkId: 'note', answer: [{ valueString: 'saved 2' }] },
            { linkId: 'calc-in-table', answer: [{ valueString: 'abc' }] }
          ]
        }
      ]
    });
    await waitFor(() => expect(inputValues('note')).toEqual(['saved 1', 'saved 2']));
    expect(inputValues('calc-in-table')).toEqual(['abc', 'abc']);

    typeInto(inputsOf('note')[0], 'saved 1 edited');
    await waitFor(() => expect(storeValues('note')).toEqual(['saved 1 edited', 'saved 2']));

    fireEvent.click(addRowButton());
    await waitFor(() => expect(inputsOf('note')).toHaveLength(3));
    typeInto(inputsOf('note')[2], 'new');
    await waitFor(() => expect(storeValues('note')).toEqual(['saved 1 edited', 'saved 2', 'new']));

    fireEvent.click(removeButtons()[0]);
    await waitFor(() => expect(storeValues('note')).toEqual(['saved 2', 'new']));
    expect(inputValues('note')).toEqual(['saved 2', 'new']);

    typeInto(inputsOf('source')[0], 'xyz');
    await waitFor(() => expect(inputValues('calc-in-table')).toEqual(['xyz', 'xyz']));
  });
});

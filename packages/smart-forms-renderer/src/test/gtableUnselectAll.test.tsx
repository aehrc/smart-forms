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

const gtable = {
  linkId: 'meds',
  type: 'group' as const,
  text: 'Medications',
  repeats: true,
  extension: [
    {
      url: 'http://hl7.org/fhir/StructureDefinition/questionnaire-itemControl',
      valueCodeableConcept: {
        coding: [{ system: 'http://hl7.org/fhir/questionnaire-item-control', code: 'gtable' }]
      }
    }
  ],
  item: [{ linkId: 'med-name', type: 'string' as const, text: 'Name' }]
};

const row = (name: string): QuestionnaireResponseItem => ({
  linkId: 'meds',
  text: 'Medications',
  item: [{ linkId: 'med-name', text: 'Name', answer: [{ valueString: name }] }]
});

const after: QuestionnaireResponseItem = {
  linkId: 'after',
  text: 'After',
  answer: [{ valueString: 'keep me' }]
};

const rows = ['one', 'two', 'three', 'four'].map(row);

function linkIdsIn(items: QuestionnaireResponseItem[] | undefined): string[] {
  return (items ?? []).flatMap((item) => [item.linkId, ...linkIdsIn(item.item)]);
}

describe('gtable "select all" unselecting every row', () => {
  test.each([
    [
      'top-level gtable',
      [gtable, { linkId: 'after', type: 'string' as const, text: 'After' }],
      [...rows, after]
    ],
    [
      'gtable nested in a group',
      [
        {
          linkId: 'outer',
          type: 'group' as const,
          text: 'Outer',
          item: [gtable, { linkId: 'after', type: 'string' as const, text: 'After' }]
        }
      ],
      [{ linkId: 'outer', text: 'Outer', item: [...rows, after] }]
    ]
  ])('%s: removes every row and keeps the following answer', async (_, items, responseItems) => {
    const questionnaire: Questionnaire = {
      resourceType: 'Questionnaire',
      status: 'draft',
      item: items
    };
    const questionnaireResponse: QuestionnaireResponse = {
      resourceType: 'QuestionnaireResponse',
      status: 'in-progress',
      item: responseItems
    };

    render(
      <SmartFormsRenderer
        questionnaire={questionnaire}
        questionnaireResponse={questionnaireResponse}
      />
    );

    const selectAll = await screen.findByLabelText('Select all rows in Medications');
    fireEvent.click(selectAll);

    await waitFor(() =>
      expect(linkIdsIn(questionnaireResponseStore.getState().updatableResponse.item)).not.toContain(
        'meds'
      )
    );
    expect(linkIdsIn(questionnaireResponseStore.getState().updatableResponse.item)).toContain(
      'after'
    );
  });
});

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

import { expect, jest, test } from '@jest/globals';
import { configure, render, waitFor } from '@testing-library/react';
import type { Extension, Questionnaire, QuestionnaireItem } from 'fhir/r4';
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

// nanoid is mocked to a constant globally - ids must be distinct here
jest.mock('nanoid', () => {
  let count = 0;
  return { nanoid: () => `id-${++count}` };
});

import { BaseRenderer } from '../components';
import RendererThemeProvider from '../theme/RendererThemeProvider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { buildForm } from '../utils';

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

const gtable: Extension = {
  url: 'http://hl7.org/fhir/StructureDefinition/questionnaire-itemControl',
  valueCodeableConcept: {
    coding: [{ system: 'http://hl7.org/fhir/questionnaire-item-control', code: 'gtable' }]
  }
};

// A repeating group with a "dose" variable, and an item whose calculated answer reads it
function createGroup(linkId: string, extension: Extension[] = []): QuestionnaireItem {
  return {
    linkId,
    type: 'group',
    text: linkId,
    repeats: true,
    extension: [
      ...extension,
      {
        url: 'http://hl7.org/fhir/StructureDefinition/variable',
        valueExpression: {
          name: 'dose',
          language: 'text/fhirpath',
          expression: `%context.item.where(linkId='${linkId}-dose').answer.value`
        }
      }
    ],
    item: [
      { linkId: `${linkId}-dose`, type: 'integer', text: 'Dose' },
      {
        linkId: `${linkId}-label`,
        type: 'string',
        text: 'Label',
        _text: {
          extension: [
            {
              url: 'http://hl7.org/fhir/StructureDefinition/cqf-expression',
              valueExpression: {
                language: 'text/fhirpath',
                expression: "'Dose is ' + %dose.toString()"
              }
            }
          ]
        }
      },
      {
        linkId: `${linkId}-double`,
        type: 'integer',
        text: 'Double',
        extension: [
          {
            url: 'http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-calculatedExpression',
            valueExpression: { language: 'text/fhirpath', expression: '%dose * 2' }
          }
        ]
      }
    ]
  };
}

function inputValues(selector: string): string[] {
  return Array.from(document.querySelectorAll<HTMLInputElement>(selector)).map(
    (input) => input.value
  );
}

test('each repetition shows its own display text and calculated answer', async () => {
  const questionnaire: Questionnaire = {
    resourceType: 'Questionnaire',
    status: 'draft',
    item: [createGroup('med'), createGroup('table', [gtable])]
  };
  const instance = (linkId: string, dose: number) => ({
    linkId,
    item: [{ linkId: `${linkId}-dose`, answer: [{ valueInteger: dose }] }]
  });

  await buildForm({
    questionnaire,
    questionnaireResponse: {
      resourceType: 'QuestionnaireResponse',
      status: 'in-progress',
      item: [instance('med', 1), instance('med', 2), instance('table', 3), instance('table', 4)]
    }
  });
  render(
    <RendererThemeProvider>
      <QueryClientProvider client={new QueryClient()}>
        <BaseRenderer />
      </QueryClientProvider>
    </RendererThemeProvider>
  );

  await waitFor(() => expect(inputValues('[data-linkid="med-double"] input')).toEqual(['2', '4']));
  const tableValues = inputValues(
    'td input:not([type="checkbox"]), td textarea:not([aria-hidden])'
  );
  expect(tableValues.filter((value) => value !== '')).toEqual(['3', '6', '4', '8']);
  expect(document.body.textContent?.match(/Dose is \d/g)).toEqual(['Dose is 1', 'Dose is 2']);
});

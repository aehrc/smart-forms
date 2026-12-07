import type { Questionnaire } from 'fhir/r4';

/**
 * The smallest questionnaire that exercises template-based extraction: one text item whose answer
 * is copied into a contained Observation template. Self-contained, so this project depends only on
 * installed packages.
 */
export const QMinimalExtract: Questionnaire = {
  resourceType: 'Questionnaire',
  id: 'MinimalExtract',
  url: 'http://example.org/Questionnaire/MinimalExtract',
  version: '0.1.0',
  name: 'MinimalExtract',
  title: 'Minimal Extract',
  status: 'draft',
  contained: [
    {
      resourceType: 'Observation',
      id: 'ObservationTemplate',
      status: 'final',
      code: {
        coding: [{ system: 'http://loinc.org', code: '29463-7', display: 'Body weight' }]
      },
      valueString: 'placeholder',
      _valueString: {
        extension: [
          {
            url: 'http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-templateExtractValue',
            valueString: "item.where(linkId='weight').answer.value"
          }
        ]
      }
    }
  ],
  item: [
    {
      extension: [
        {
          url: 'http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-templateExtract',
          extension: [{ url: 'template', valueReference: { reference: '#ObservationTemplate' } }]
        }
      ],
      linkId: 'weight-group',
      type: 'group',
      text: 'Weight',
      item: [
        {
          linkId: 'weight',
          type: 'string',
          text: 'Weight'
        }
      ]
    }
  ]
};

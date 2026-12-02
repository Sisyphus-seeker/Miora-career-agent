import { initialResumeState as sample } from "@/config/initialResumeData";
import { hasMeaningfulRichTextContent } from "@/lib/richText";
import type { ResumeData } from "@/types/resume";

export const templateExample = sample;

function exampleId(section: string, id: string) {
  return `template-${section}-${id}`;
}

/** Only the editor structure is saved. Example strings stay in the fixture. */
export function templateExampleFields(resume: ResumeData): Partial<ResumeData> {
  return {
    templateExamples: true,
    basic: {
      ...resume.basic,
      customFields: resume.basic.customFields?.length ? resume.basic.customFields :
        sample.basic.customFields.map(({ id, icon }) => ({
          id: exampleId("basic", id), icon, label: "", value: "", visible: true,
        })),
    },
    education: resume.education.length ? resume.education : sample.education.map(({ id }) => ({
      id: exampleId("education", id), school: "", major: "", degree: "",
      startDate: "", endDate: "", description: "", gpa: "", visible: true,
    })),
    experience: resume.experience.length ? resume.experience : sample.experience.map(({ id }) => ({
      id: exampleId("experience", id), company: "", position: "",
      date: "", details: "", visible: true,
    })),
    projects: resume.projects.length ? resume.projects : sample.projects.map(({ id }) => ({
      id: exampleId("projects", id), name: "", role: "", date: "", description: "", visible: true,
    })),
  };
}

type ExampleSection = "education" | "experience" | "projects";

export function templateExampleRow<Section extends ExampleSection>(section: Section, id: string) {
  const rows: ReadonlyArray<(typeof sample)[Section][number]> = sample[section];
  return rows.find(row => exampleId(section, row.id) === id);
}

export function templateExampleContact(id: string) {
  return sample.basic.customFields.find(field => exampleId("basic", field.id) === id);
}

export function filledTemplateResume(resume: ResumeData): ResumeData {
  if (!resume.templateExamples) return resume;
  const anyText = (...fields: Array<string | undefined>) => fields.some(value => value?.trim());
  return {
    ...resume,
    basic: { ...resume.basic, customFields: (resume.basic.customFields ?? []).filter(field => anyText(field.value)) },
    education: resume.education.filter(item =>
      anyText(item.school, item.major, item.degree, item.startDate, item.endDate, item.gpa) ||
      hasMeaningfulRichTextContent(item.description)),
    experience: resume.experience.filter(item =>
      anyText(item.company, item.position, item.date) || hasMeaningfulRichTextContent(item.details)),
    projects: resume.projects.filter(item =>
      anyText(item.name, item.role, item.date, item.link) || hasMeaningfulRichTextContent(item.description)),
  };
}

export function hasFilledTemplateResume(resume: ResumeData) {
  const { basic } = resume;
  return !!(basic.name?.trim() || basic.title?.trim() || basic.photo || basic.email?.trim() ||
    basic.phone?.trim() || basic.location?.trim() || basic.birthDate?.trim() ||
    basic.employementStatus?.trim() || basic.customFields.length || resume.education.length ||
    resume.experience.length || resume.projects.length || resume.certificates.length ||
    resume.publications?.length || Object.values(resume.customData).some(items => items.length) ||
    hasMeaningfulRichTextContent(resume.skillContent) || hasMeaningfulRichTextContent(resume.selfEvaluationContent));
}

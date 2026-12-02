import { cn } from "@/lib/utils";
import { useResumeStore } from "@/store/useResumeStore";
import { Reorder } from "framer-motion";
import { PlusCircle } from "lucide-react";
import { useTranslations } from "@/i18n/compat/client";
import { Button } from "@/components/ui/button";
import EducationItem from "./EducationItem";
import { Education } from "@/types/resume";
import { generateUUID } from "@/utils/uuid";

const EducationPanel = () => {
  const t = useTranslations('workbench.educationPanel');
  const { activeResume, updateEducation, updateEducationBatch } =
    useResumeStore();
  const { education = [] } = activeResume || {};
  const handleCreateProject = () => {
    const blank = activeResume?.templateExamples;
    const newEducation: Education = {
      id: generateUUID(),
      school: blank ? "" : t('defaultProject.school'),
      major: blank ? "" : t('defaultProject.major'),
      degree: blank ? "" : t('defaultProject.degree'),
      startDate: blank ? "" : "2015-09-01",
      endDate: blank ? "" : "2019-06-30",
      description: "",
      visible: true,
    };
    updateEducation(newEducation);
  };

  return (
    <div
      className={cn(
        "space-y-4 px-4 py-4 rounded-lg",
        "dark:bg-card/30",
      )}
    >
      <Reorder.Group
        axis="y"
        values={education}
        onReorder={(newOrder) => {
          updateEducationBatch(newOrder);
        }}
        className="space-y-3"
      >
        {(education || []).map((education) => (
          <EducationItem
            key={education.id}
            education={education}
          ></EducationItem>
        ))}

        <Button onClick={handleCreateProject} className="w-full">
          <PlusCircle className="w-4 h-4 mr-2" />
          {t('addButton')}
        </Button>
      </Reorder.Group>
    </div>
  );
};

export default EducationPanel;

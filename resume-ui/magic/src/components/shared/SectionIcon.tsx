// Modified for miora: use one vector icon family for stored legacy section icons.
import { BookOpen, UserRound, Briefcase, Folder, GraduationCap, Zap, FileText } from "lucide-react";

/** Keep stored section icons serializable, while supporting a publication icon. */
export default function SectionIcon({ icon }: { icon?: string }) {
  const Component = ({publications:BookOpen,'👤':UserRound,'💼':Briefcase,'🚀':Folder,'🎓':GraduationCap,'⚡':Zap} as any)[icon || ''] || FileText;
  return <Component className="inline-block h-[1em] w-[1em] align-[-0.125em]" aria-hidden="true" />;
}

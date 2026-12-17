import type { AssistantMail } from "@shared/assistant-types";

/** 우편의 문단. 남이 쓴 글이므로 마크다운으로 풀지 않고 글자 그대로 보인다. */
export function MailSections({ sections }: { sections: AssistantMail["sections"] }) {
  if (sections.length === 0) return null;
  return (
    <dl className="orchestra-sections">
      {sections.map((section, index) => (
        <div key={index}>
          {section.heading ? <dt>{section.heading}</dt> : null}
          {section.body ? <dd>{section.body}</dd> : null}
        </div>
      ))}
    </dl>
  );
}

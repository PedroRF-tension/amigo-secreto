"use client";

import { Tabs } from "@heroui/react";
import type { Stage } from "@/domain/stage";

const LABELS = { pessoas: "Pessoas", votos: "Votos", resultado: "Resultado", ajustes: "Ajustes" } as const;

type TabId = keyof typeof LABELS;

/**
 * An area only shows once it can hold something: no votes before the form goes out, no result before the
 * draw. The order never changes, so a tab stays where the thumb remembers it.
 */
const STAGE_TABS: Record<Stage, { tabs: TabId[]; opensOn: TabId }> = {
  draft: { tabs: ["pessoas", "ajustes"], opensOn: "pessoas" },
  collecting: { tabs: ["pessoas", "votos", "ajustes"], opensOn: "pessoas" },
  // A closed form means review and a draw means delivery, so a stage change lands there.
  closed: { tabs: ["pessoas", "votos", "ajustes"], opensOn: "votos" },
  drawn: { tabs: ["pessoas", "votos", "resultado", "ajustes"], opensOn: "resultado" },
};

/** Each area is its own server component, so parallel work rarely touches the same file. */
export function EventTabs({ areas, stage }: { areas: Record<TabId, React.ReactNode>; stage: Stage }) {
  const { tabs, opensOn } = STAGE_TABS[stage];
  return (
    <Tabs className="w-full min-w-0" defaultSelectedKey={opensOn} variant="secondary">
      <Tabs.ListContainer>
        <Tabs.List aria-label="Áreas do evento">
          {tabs.map((id) => (
            <Tabs.Tab className="h-10 px-2" id={id} key={id}>
              {LABELS[id]}
              <Tabs.Indicator />
            </Tabs.Tab>
          ))}
        </Tabs.List>
      </Tabs.ListContainer>
      {tabs.map((id) => (
        <Tabs.Panel className="px-0 pt-4 pb-0" id={id} key={id}>
          {areas[id]}
        </Tabs.Panel>
      ))}
    </Tabs>
  );
}

import { toDeadlineInput } from "@/domain/events/deadline";
import type { EventRow } from "@/domain/events/queries";
import { countAnswered, listOptionsForEditing } from "@/domain/events/setup";
import { formatDeadline } from "@/lib/format";
import { SectionHeader } from "../../../_components/section-header";
import { DeleteEventButton } from "../_settings/delete-event-button";
import { DetailsForm } from "../_settings/details-form";
import { OptionsEditor } from "../_settings/options-editor";
import { ScheduleForm } from "../_settings/schedule-form";
import { ReadOnlyFacts, SettingsSection } from "../_settings/settings-section";

/** Each editor is told only what it shows, so nothing else of the Event reaches the page's data. */
export async function SettingsArea({ event }: { event: EventRow }) {
  const [options, answered] = await Promise.all([listOptionsForEditing(event.id), countAnswered(event.id)]);
  const invited = event.stage !== "draft";
  const frozen = event.stage === "drawn";

  return (
    <div className="flex flex-col gap-6">
      <DetailsForm eventId={event.id} locked={invited} name={event.name} organizerName={event.organizerName} />
      {frozen ? (
        <SettingsSection note="O sorteio já foi feito, então o prazo não muda mais." title="Prazo">
          <ReadOnlyFacts
            facts={[
              { label: "Prazo para responder", value: event.deadlineAt ? formatDeadline(event.deadlineAt) : "Sem prazo" },
              { label: "Sorteio automático", value: event.autoDraw ? "Ligado" : "Desligado" },
            ]}
          />
        </SettingsSection>
      ) : (
        <ScheduleForm
          autoDraw={event.autoDraw}
          closed={event.stage === "closed"}
          deadline={event.deadlineAt ? toDeadlineInput(event.deadlineAt) : ""}
          eventId={event.id}
          invited={invited}
        />
      )}
      <OptionsEditor
        answered={answered}
        eventId={event.id}
        frozen={frozen}
        kind="variation"
        options={options.variations}
        title="Variações"
      />
      <OptionsEditor
        answered={answered}
        eventId={event.id}
        frozen={frozen}
        kind="priceRange"
        options={options.priceRanges}
        title="Faixas de preço"
      />
      <section className="mt-6 flex flex-col items-start gap-2">
        <SectionHeader
          description="Excluir apaga o evento, as pessoas, as respostas e o sorteio."
          title="Zona de perigo"
        />
        <DeleteEventButton eventId={event.id} name={event.name} />
      </section>
    </div>
  );
}

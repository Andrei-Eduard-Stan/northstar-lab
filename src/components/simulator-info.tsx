import { FlaskConicalIcon, InfoIcon } from "lucide-react";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SIMULATOR_FACTS, SIMULATOR_LIMITS, SIMULATOR_SUMMARY, SIMULATOR_TITLE } from "@/lib/simulator-info";

/** Header icon that opens a short panel: what the simulator is and its main limits. */
export function SimulatorInfo() {
  const titleId = useId();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className="size-8" aria-label="About this simulator" title="About this simulator">
          <InfoIcon aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" aria-labelledby={titleId} className="w-[min(28rem,calc(100vw-1.5rem))] p-0">
        <div className="max-h-[min(80vh,40rem)] overflow-y-auto p-4 text-sm">
          <div className="flex items-start gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-primary/10 text-primary">
              <FlaskConicalIcon aria-hidden="true" className="size-5" />
            </span>
            <div className="space-y-1">
              <h2 id={titleId} className="leading-tight font-semibold">
                {SIMULATOR_TITLE}
              </h2>
              <p className="text-muted-foreground">{SIMULATOR_SUMMARY}</p>
            </div>
          </div>
          <InfoList title="What this is" items={SIMULATOR_FACTS} />
          <InfoList title="Main limitations" items={SIMULATOR_LIMITS} />
        </div>
      </PopoverContent>
    </Popover>
  );
}

function InfoList({ title, items }: { title: string; items: readonly string[] }) {
  return (
    <section className="mt-4">
      <h3 className="font-medium">{title}</h3>
      <ul className="mt-1.5 list-disc space-y-1 pl-5 text-muted-foreground">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </section>
  );
}

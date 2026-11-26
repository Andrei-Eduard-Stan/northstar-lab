import { useId, useMemo } from "react";
import { DownloadIcon, SaveIcon } from "lucide-react";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { toast } from "sonner";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { reportAccess, reportCsv, type ReportCell, type ReportDefinition } from "@/lab/reports";
import type { World } from "@/lab/types";
import { REPORT_ROW_LIMIT, reportFileName } from "@/lib/reports-ui";
import { useUiStore } from "@/lib/store";
import { TONE_CLASSES } from "@/lib/tone";
import { cn } from "@/lib/utils";
import { engine, workspace } from "@/state/lab";

const chartConfig: ChartConfig = { value: { label: "Count", color: "var(--chart-1)" } };

function cellText(value: ReportCell): string {
  if (value === null) return "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return value.toLocaleString("en-GB");
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return new Date(value).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return value;
}

export function ReportView({ world, def }: { world: World; def: ReportDefinition }) {
  const id = useId();
  const access = reportAccess(world, engine.personaId, def);
  const report = useMemo(() => (access.allowed ? def.build(world, engine.now()) : null), [world, def, access.allowed]);

  if (!access.allowed || !report) {
    return (
      <article aria-labelledby={`${id}-t`} className="space-y-2 rounded-lg border bg-card p-4">
        <h2 id={`${id}-t`} className="text-lg font-semibold">
          {def.title}
        </h2>
        <p role="status" className="text-sm">
          <span className="font-medium">Access denied. </span>
          {access.reason} Switch persona in the top bar to run this report.
        </p>
      </article>
    );
  }

  const csv = () => reportCsv(report);
  const fileName = reportFileName(def.id, engine.now());
  const download = () => {
    const url = URL.createObjectURL(new Blob([csv()], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    useUiStore.getState().announce(`Downloading ${fileName}`);
  };
  const save = () => {
    const r = workspace.write(fileName, csv());
    if (!r.ok) {
      toast.error(r.error);
      return;
    }
    toast.success(`Saved C:\\Lab\\${fileName}`, { description: `PowerShell: Import-Csv .\\${fileName}` });
    useUiStore.getState().announce(`Saved ${fileName} in C:\\Lab`);
  };
  const breakdown = (report.breakdown ?? []).slice(0, 12);
  const shown = report.rows.slice(0, REPORT_ROW_LIMIT);

  return (
    <article aria-labelledby={`${id}-t`} className="space-y-5 rounded-lg border bg-card p-4">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={`${id}-t`} className="mr-auto text-lg font-semibold">
            {report.title}
          </h2>
          <Button size="sm" variant="outline" onClick={download}>
            <DownloadIcon aria-hidden="true" /> Download CSV
          </Button>
          <Button size="sm" variant="outline" onClick={save}>
            <SaveIcon aria-hidden="true" /> Save to C:\Lab
          </Button>
        </div>
        <p className="text-sm">{report.description}</p>
        <p className="text-xs">
          PowerShell: <code className="ns-mono break-all">Get-LabReport -Name {def.id} | Export-Csv .\{fileName}</code>
        </p>
      </div>
      <ul aria-label="Headline figures" className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
        {report.figures.map((f) => (
          <li key={f.label} className={cn("rounded-md border p-3", f.tone && f.tone !== "neutral" ? TONE_CLASSES[f.tone] : "bg-background")}>
            <span className="block text-xs">{f.label}</span>
            <span className="block text-xl font-semibold tabular-nums">{typeof f.value === "number" ? f.value.toLocaleString("en-GB") : f.value}</span>
          </li>
        ))}
      </ul>
      {breakdown.length > 0 && (
        <section aria-labelledby={`${id}-chart`} className="space-y-2">
          <h3 id={`${id}-chart`} className="text-sm font-semibold">
            Breakdown
          </h3>
          <div role="img" aria-label={`Breakdown: ${breakdown.map((b) => `${b.label} ${b.value}`).join(", ")}`}>
            <ChartContainer config={chartConfig} className="aspect-auto w-full" style={{ height: Math.max(140, breakdown.length * 34 + 30) }}>
              <BarChart data={breakdown} layout="vertical" margin={{ left: 8, right: 16 }}>
                <CartesianGrid horizontal={false} />
                <XAxis type="number" allowDecimals={false} tickLine={false} axisLine={false} />
                <YAxis type="category" dataKey="label" width={150} tickLine={false} axisLine={false} />
                <ChartTooltip content={<ChartTooltipContent hideLabel={false} />} />
                <Bar dataKey="value" fill="var(--color-value)" radius={3} />
              </BarChart>
            </ChartContainer>
          </div>
        </section>
      )}
      <section aria-labelledby={`${id}-rows`} className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id={`${id}-rows`} className="mr-auto text-sm font-semibold">
            Rows
          </h3>
          <StatusBadge tone="neutral">{report.rows.length.toLocaleString("en-GB")} rows</StatusBadge>
        </div>
        {report.rows.length === 0 ? (
          <p className="text-sm">Nothing to report: every item passes.</p>
        ) : (
          <div className="overflow-x-auto rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  {report.columns.map((c) => (
                    <TableHead key={c} scope="col" className="whitespace-nowrap">
                      {c}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((row, i) => (
                  <TableRow key={i}>
                    {report.columns.map((c) => (
                      <TableCell key={c} className="max-w-80 align-top whitespace-normal">
                        {cellText(row[c] ?? null)}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {report.rows.length > shown.length && (
          <p className="text-sm">
            Showing the first {shown.length} of {report.rows.length.toLocaleString("en-GB")} rows. The CSV has them all.
          </p>
        )}
      </section>
    </article>
  );
}

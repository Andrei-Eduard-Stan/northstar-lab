import { toast } from "sonner";
import { useConfirm } from "@/hooks/use-confirm";
import { labFilesFrom, prepareExerciseFiles } from "@/lab/learning";
import type { ExerciseDef, ExerciseMode } from "@/lab/learning-types";
import { personaById } from "@/lab/permissions";
import { errorText } from "@/lib/lab-actions";
import { MODE_LABEL } from "@/lib/learn-ui";
import { useUiStore } from "@/lib/store";
import { engine, setPersona, workspace } from "@/state/lab";

/** Start an exercise from the UI: confirm, write its files, apply its starting state, switch persona. */
export function useStartExercise(onStarted?: () => void) {
  const confirm = useConfirm();
  return async (def: ExerciseDef, mode: ExerciseMode) => {
    const persona = personaById(def.persona);
    const files = (def.files ?? []).map((f) => f.name);
    const ok = await confirm({
      title: `Start "${def.title}" (${MODE_LABEL[mode]})?`,
      description: `Starting applies the exercise's starting state to this lab (${def.initialState[0] ?? "see the exercise card"}) and switches you to the ${persona.label} persona.${files.length ? ` ${files.join(" and ")} will be added to C:\\Lab if missing.` : ""}`,
      confirmLabel: `Start ${MODE_LABEL[mode].toLowerCase()}`,
    });
    if (!ok) return false;
    try {
      prepareExerciseFiles(def, workspace);
      engine.startExercise(def.id, mode, labFilesFrom(workspace));
      setPersona(def.persona);
    } catch (error) {
      toast.error(errorText(error));
      return false;
    }
    const message = `${def.title} started in ${MODE_LABEL[mode]} mode, as ${persona.label}.`;
    toast.success(message, { description: `PowerShell: Start-LabExercise -Id ${def.id} -Mode ${MODE_LABEL[mode]}` });
    useUiStore.getState().announce(message);
    onStarted?.();
    return true;
  };
}

// Every console command, in one list (the session, the device script runner
// and the command reference generator all use it).

import { AD_COMMANDS } from "./commands/ad";
import { AUTOMATION_COMMANDS } from "./commands/automation";
import { AZURE_COMMANDS } from "./commands/azure";
import { AZURE_BUILD_COMMANDS } from "./commands/azure-build";
import { IAC_COMMANDS } from "./commands/iac";
import { LEARNING_COMMANDS } from "./commands/learning";
import { CORE_COMMANDS } from "./commands/core";
import { ENDPOINT_COMMANDS } from "./commands/endpoint";
import { GRAPH_ALL_COMMANDS } from "./commands/graph";
import { INFRA_COMMANDS } from "./commands/infra";
import { INTUNE_COMMANDS } from "./commands/intune";
import { LAB_COMMANDS } from "./commands/lab";
import { PYTHON_COMMANDS } from "./commands/python";

export const ALL_COMMANDS = [...CORE_COMMANDS, ...AD_COMMANDS, ...LAB_COMMANDS, ...INFRA_COMMANDS, ...ENDPOINT_COMMANDS, ...AUTOMATION_COMMANDS, ...GRAPH_ALL_COMMANDS, ...INTUNE_COMMANDS, ...AZURE_COMMANDS, ...AZURE_BUILD_COMMANDS, ...IAC_COMMANDS, ...LEARNING_COMMANDS, ...PYTHON_COMMANDS];

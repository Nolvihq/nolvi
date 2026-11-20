import { Inject, Injectable, type OnApplicationBootstrap } from "@nestjs/common";
import { armInstallCode } from "@kessel/auth";
import { InstanceConfigService } from "./instance-config.service";

// Instance fermée sans aucun compte : tire le code d'installation et l'écrit dans les journaux du
// conteneur, seul canal (D-02). Mode ouvert : aucun code, le premier compte n'a aucun privilège d'instance.
// Le réarmement après suppression du dernier compte est au plan 19.
@Injectable()
export class InstallCodeBootstrap implements OnApplicationBootstrap {
  constructor(@Inject(InstanceConfigService) private readonly instanceConfig: InstanceConfigService) {}

  async onApplicationBootstrap(): Promise<void> {
    if (this.instanceConfig.get().signupMode !== "closed") return;
    if ((await this.instanceConfig.countUsers()) > 0) return;
    // Seul console.log assumé du projet : la ligne est destinée à l'opérateur, hors journal applicatif.
    armInstallCode((line) => console.log(line));
  }
}

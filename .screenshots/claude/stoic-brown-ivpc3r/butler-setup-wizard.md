# Butler launch triggers the model package install

**Shows:** launching Butler with its default model (Llama 3.2 3B) not installed — loadActiveModel runs ensurePackage, which opens the Setup wizard; Butler waits in its Loading state. Cancel surfaces as "Model install cancelled." in Butler.
**Area:** js/apps/butler/ · js/packages/
**Used in:** PR #423 · commit bd95df7a
**Captured:** 2026-07-08

![Butler loading while the Llama 3.2 3B Setup wizard offers Install](./butler-setup-wizard.png)

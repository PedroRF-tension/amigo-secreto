import { unstable_rethrow } from "next/navigation";

/**
 * Runs a server action from a tap. On a phone the connection drops, and a rejected action would take
 * down the whole page, so it becomes a message. Next's own redirect, sent when the session has
 * expired, still has to get through.
 */
export async function attempt<Result extends { error?: string; code?: string }>(
  action: () => Promise<Result>,
): Promise<Result | { error: string; code?: undefined }> {
  try {
    return await action();
  } catch (error) {
    unstable_rethrow(error);
    return { error: "Não deu para salvar. Confira a conexão e tente de novo." };
  }
}

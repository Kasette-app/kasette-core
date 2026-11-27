/**
 * The Kasette account's error messages (thrown in French by kasetteWallet.ts)
 * in every language of the site, translated where they are shown.
 */
type Tr = [en: string, es: string, de: string, pt: string];
const IDX: Record<string, number> = { en: 0, es: 1, de: 2, pt: 3 };

const ERRORS: Record<string, Tr> = {
  "Ces mots ne forment pas une phrase de secours valide.": ["These words don't form a valid recovery phrase.", "Estas palabras no forman una frase de recuperación válida.", "Diese Wörter ergeben keine gültige Wiederherstellungsphrase.", "Estas palavras não formam uma frase de recuperação válida."],
  "Ton code doit faire au moins 6 caractères.": ["Your code must be at least 6 characters.", "Tu código debe tener al menos 6 caracteres.", "Dein Code muss mindestens 6 Zeichen haben.", "O teu código tem de ter pelo menos 6 caracteres."],
  "Ton code doit faire au moins 8 caractères.": ["Your code must be at least 8 characters.", "Tu código debe tener al menos 8 caracteres.", "Dein Code muss mindestens 8 Zeichen haben.", "O teu código tem de ter pelo menos 8 caracteres."],
  "Pas de wallet Kasette dans ce navigateur.": ["No Kasette account in this browser.", "No hay cuenta Kasette en este navegador.", "Kein Kasette-Konto in diesem Browser.", "Não há conta Kasette neste navegador."],
  "Code incorrect.": ["Wrong code.", "Código incorrecto.", "Falscher Code.", "Código incorreto."],
  "L'ouverture sans code n'est pas activée ici.": ["Opening without a code isn't turned on here.", "La apertura sin código no está activada aquí.", "Öffnen ohne Code ist hier nicht aktiviert.", "A abertura sem código não está ativada aqui."],
  "Empreinte annulée.": ["Fingerprint cancelled.", "Huella cancelada.", "Fingerabdruck abgebrochen.", "Impressão digital cancelada."],
  "Cet appareil ne permet pas encore d'ouvrir le compte par empreinte ou visage. Garde ton code.": ["This device can't yet open the account with fingerprint or face. Keep your code.", "Este dispositivo aún no permite abrir la cuenta con huella o cara. Conserva tu código.", "Dieses Gerät kann das Konto noch nicht per Fingerabdruck oder Gesicht öffnen. Behalte deinen Code.", "Este dispositivo ainda não permite abrir a conta com impressão digital ou rosto. Guarda o teu código."],
  "Empreinte non reconnue. Utilise ton code.": ["Fingerprint not recognised. Use your code.", "Huella no reconocida. Usa tu código.", "Fingerabdruck nicht erkannt. Nutze deinen Code.", "Impressão digital não reconhecida. Usa o teu código."],
  "L'empreinte n'est pas activée sur cet appareil.": ["Fingerprint isn't turned on on this device.", "La huella no está activada en este dispositivo.", "Der Fingerabdruck ist auf diesem Gerät nicht aktiviert.", "A impressão digital não está ativada neste dispositivo."],
  "Ta clé d'accès n'a pas répondu. Réessaie, ou utilise tes mots de secours.": ["Your passkey didn't respond. Try again, or use your recovery words.", "Tu llave de acceso no respondió. Inténtalo de nuevo o usa tus palabras de recuperación.", "Dein Passkey hat nicht reagiert. Versuch es nochmal oder nutze deine Wiederherstellungswörter.", "A tua chave de acesso não respondeu. Tenta de novo ou usa as tuas palavras de recuperação."],
  "Sauvegarde annulée.": ["Backup cancelled.", "Copia cancelada.", "Sicherung abgebrochen.", "Cópia cancelada."],
  "Cet appareil ne permet pas encore cette sauvegarde. Garde tes mots de secours.": ["This device doesn't support this backup yet. Keep your recovery words.", "Este dispositivo aún no permite esta copia. Conserva tus palabras de recuperación.", "Dieses Gerät unterstützt diese Sicherung noch nicht. Behalte deine Wiederherstellungswörter.", "Este dispositivo ainda não permite esta cópia. Guarda as tuas palavras de recuperação."],
  "Les nœuds Kasette sont injoignables : la sauvegarde n'est pas faite. Réessaie plus tard.": ["The Kasette nodes can't be reached: the backup wasn't made. Try again later.", "No se puede contactar con los nodos de Kasette: la copia no se ha hecho. Inténtalo más tarde.", "Die Kasette-Knoten sind nicht erreichbar: Die Sicherung wurde nicht erstellt. Versuch es später nochmal.", "Os nós do Kasette estão inacessíveis: a cópia não foi feita. Tenta mais tarde."],
  "Aucune sauvegarde pour cette clé d'accès. Utilise tes mots de secours.": ["No backup for this passkey. Use your recovery words.", "No hay copia para esta llave de acceso. Usa tus palabras de recuperación.", "Keine Sicherung für diesen Passkey. Nutze deine Wiederherstellungswörter.", "Não há cópia para esta chave de acesso. Usa as tuas palavras de recuperação."],
  "Cette clé d'accès n'ouvre pas la sauvegarde.": ["This passkey doesn't open the backup.", "Esta llave de acceso no abre la copia.", "Dieser Passkey öffnet die Sicherung nicht.", "Esta chave de acesso não abre a cópia."],
  "Suppression impossible : les nœuds n'ont pas tous répondu. Réessaie.": ["Deletion failed: not all nodes answered. Try again.", "No se pudo borrar: no todos los nodos respondieron. Inténtalo de nuevo.", "Löschen fehlgeschlagen: nicht alle Knoten haben geantwortet. Versuch es nochmal.", "Não foi possível apagar: nem todos os nós responderam. Tenta de novo."],
};

/** An account error in the given locale (French is the original). */
export function walletErrorText(message: string, locale: string): string {
  const i = IDX[locale];
  return i === undefined ? message : (ERRORS[message]?.[i] ?? message);
}

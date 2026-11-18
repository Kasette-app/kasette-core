/** Name used to match the same artist despite case, accents and punctuation ("Beyoncé" = "beyonce"). */
export function artistKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

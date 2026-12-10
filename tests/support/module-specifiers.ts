// Spécificateurs de module d'un source TypeScript : import/export ... from, import("..."), require("..."), import "...".
// Les commentaires sont retirés d'abord pour qu'une mention en prose ne compte pas.
// Partagé par tests/module-contract.spec.ts (frontière entre packages) et tests/ee-boundary.spec.ts (frontière avec ee/).
// Fichier de support, pas un spec : il n'importe aucun spec.
export function moduleSpecifiers(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\/|(^|[^:\\])\/\/.*$/gm, "$1");
  const patterns = [
    /\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\bimport\s*["']([^"']+)["']/g,
  ];
  const found = new Set<string>();
  for (const pattern of patterns) {
    for (const match of code.matchAll(pattern)) found.add(match[1]);
  }
  return [...found];
}

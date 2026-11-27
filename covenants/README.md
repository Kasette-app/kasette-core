# Covenant AccessPass (phase 3)

`access_pass.sil` est le pass d'abonnement en SilverScript (Kaspa, Toccata).
Le pass est une sortie de transaction (UTXO) verrouillée par le covenant.
Son état est `owner` (clé publique), `tier` (1 Standard, 2 Lossless, 3 Hi-Res)
et `expires` (score DAA, 10 par seconde).

| Action | Comment | Signature |
|---|---|---|
| mint | transaction normale : paie le trésor et crée la sortie du pass | Kastle (KAS envoyés) |
| renew | sortie 0 : trésor ≥ prix du palier ; sortie 1 : même propriétaire, `expires = max(maintenant, expires) + période` | aucune : tout le monde peut offrir un mois, personne ne peut prendre le pass |
| close | une fois le pass expiré, la caution (moins 0,01 KAS de frais au plus) repart vers l'adresse du propriétaire | aucune : Kastle ne sait pas signer à l'intérieur d'un covenant, et l'argent ne peut aller qu'au propriétaire |
| revoke | hors chaîne (liste consultée par le serveur audio), comme le veut la roadmap | — |

« Maintenant » est le lock time de la transaction, que le nœud n'accepte que s'il
est déjà atteint. Mettre un lock time plus bas ne fait que raccourcir son propre pass.

**Limite connue :** un covenant ne peut pas garantir sa propre naissance.
N'importe qui peut créer une sortie avec ce script et une date d'expiration
inventée. L'indexeur ne doit donc reconnaître un pass que si sa transaction
de mint a payé le prix au trésor, puis suivre la chaîne des `renew`. Les
« covenant IDs » de Toccata pourraient lier la lignée on-chain ; ce n'est pas
encore étudié.

## Compiler et tester

Outils : Rust (chaîne `stable-x86_64-pc-windows-gnu`), MinGW (WinLibs) et
[kaspanet/silverscript](https://github.com/kaspanet/silverscript) au commit
`15b7bc2`.

```bash
silverc access_pass.sil --ctor ctor.json
```

`tests/access_pass.rs` contient 13 tests. Le vrai moteur de script Kaspa
exécute le covenant compilé dans des transactions construites pour le test :
renouvellement d'un pass expiré ou actif, montée de palier, paiement
insuffisant, mauvais destinataire, expiration trop longue, changement de
propriétaire, palier inconnu, caution prélevée, clôture seulement après
expiration, seulement vers le propriétaire et avec des frais plafonnés.

`cargo test` dans ce dossier lance les tests. Sous Windows, Smart App Control
bloque certains scripts de build récents (bzip2-sys, pest_stack_guard). Les
tests ont donc été lancés depuis le workspace silverscript, dans
`silverscript-abi/tests/`, où ces scripts étaient déjà construits : 13/13 OK
le 2026-10-29.

**Pas audité** de façon indépendante, SilverScript non plus. Ce covenant est déployé sur mainnet et garde la caution des abonnés : ne verse que ce que tu acceptes de risquer.

## Versions du script

Le site garde chaque gabarit compilé (`src/lib/kaspa/testnet/access-pass-template-v*.json`)
pour relire les pass existants ; `gateway/pass.mjs` accepte les versions 1 à 4.
Un renouvellement crée toujours un pass de la version actuelle.

| Version | Changement | Prix Standard / Lossless / Hi-Res (KAS) | Gabarit |
|---|---|---|---|
| 1 | `close` demandait la signature du propriétaire, impossible avec Kastle (pas de bouton) | 150 / 225 / 275 | `access-pass-template-v1.json` |
| 2 | `close` sans signature | 150 / 225 / 275 | `access-pass-template-v2.json` |
| 3 | Prix du 2026-11-04 | 125 / 175 / 225 | `access-pass-template-v3.json` |
| 4 (actuelle) | Prix du 2026-11-10, compilée par `scripts/build-access-pass.mjs` | 150 / 225 / 300 | `access-pass-template-v4.json` |

Le palier 2 (Lossless, vendu « Hi-Fi ») n'est plus commercialisé ; il reste
accepté pour les pass existants. Le palier 3 est vendu « CD / Studio ».

Essais sur testnet-10 (29 oct. 2026) : mint `345969f7…`, renew `c70b43af…`,
close `ee68dc782521…` (0,997 KAS rendus, pass de test expiré dépensé).

## Minter et pass lié à KASETTE_PASS_ID (prototype, non déployé)

`minter.sil` et `pass_linked.sil` garantissent la naissance d'un pass sur la
chaîne grâce aux covenant IDs de Toccata. Kasette crée le minter une fois ;
son covenant ID devient `KASETTE_PASS_ID`. Un pass est authentique si et
seulement si sa sortie porte cet ID.

- **mint** (minter) : sortie 0 = prix payé au trésor, sortie 1 = le minter
  recréé à l'identique, sortie 2 = le nouveau pass (gabarit de
  `pass_linked.sil`, vérifié par son empreinte), expiration = lock time +
  30 jours. Le minter autorise exactement ces deux sorties liées à l'ID.
  Aucune signature : n'importe qui peut payer un pass, pour n'importe qui.
- **renew** (pass lié) : mêmes règles que `access_pass.sil`, et le
  successeur, en sortie 1, est la seule sortie qui garde l'ID.
- **close** (pass lié) : la caution revient au propriétaire, et plus aucune
  sortie ne porte l'ID.

`tests/minter.rs` contient 12 tests. Le contexte de covenant du consensus
vérifie les IDs, puis le moteur exécute les scripts dans des transactions
version 1. Les tests couvrent la genèse du minter et un faux pass qui
revendique l'ID (refusé par le consensus). Pour le mint : le cas valide, le
paiement insuffisant, une période trop longue, un minter remplacé, un pass
sans lien ou un second pass. Pour le renew : la conservation de l'ID, un ID
abandonné, un pass dédoublé, le paiement et l'expiration. Enfin la clôture.
Résultat : 12/12 OK le 2026-10-29, depuis le workspace silverscript comme les
autres tests.

**Pas déployé :** ces transactions doivent être en version 1, que Kastle ne
signe pas pour un site et que l'API REST ne sait pas diffuser (voir la
roadmap, phase 3).

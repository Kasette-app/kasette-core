//! Minter + linked pass tests (KASETTE_PASS_ID): the Kaspa script engine
//! runs the compiled covenants in version-1 transactions with covenant
//! bindings, and the consensus covenant context checks the IDs.

use kaspa_addresses::{Address, Prefix, Version};
use kaspa_consensus_core::Hash;
use kaspa_consensus_core::hashing::covenant_id::covenant_id;
use kaspa_consensus_core::hashing::sighash::SigHashReusedValuesUnsync;
use kaspa_consensus_core::tx::{
    CovenantBinding, PopulatedTransaction, ScriptPublicKey, Transaction, TransactionId, TransactionInput, TransactionOutpoint,
    TransactionOutput, UtxoEntry, VerifiableTransaction,
};
use kaspa_txscript::caches::Cache;
use kaspa_txscript::covenants::CovenantsContext;
use kaspa_txscript::script_builder::ScriptBuilder;
use kaspa_txscript::{EngineCtx, EngineFlags, TxScriptEngine, pay_to_address_script, pay_to_script_hash_script};
use kaspa_txscript_errors::TxScriptError;
use secp256k1::{Keypair, Secp256k1, SecretKey};
use silverscript_abi::{ArtifactValue, SilAbiArtifact, encode_contract_entry_sig_script};
use silverscript_lang::compiler::{CompileOptions, compile_to_sil_abi_artifact_with_options};

const PASS_SOURCE: &str = include_str!("../pass_linked.sil");
const MINTER_SOURCE: &str = include_str!("../minter.sil");
const PRICES: [i64; 3] = [15_000_000_000, 22_500_000_000, 27_500_000_000];
const PERIOD: i64 = 30 * 24 * 3600 * 10;
const DEPOSIT: u64 = 100_000_000;
const MINTER_VALUE: u64 = 100_000_000;
const NOW: i64 = 600_000_000;

fn keypair(seed: u8) -> Keypair {
    Keypair::from_secret_key(&Secp256k1::new(), &SecretKey::from_slice(&[seed; 32]).unwrap())
}

fn xonly(kp: &Keypair) -> Vec<u8> {
    kp.x_only_public_key().0.serialize().to_vec()
}

fn p2pk(kp: &Keypair) -> ScriptPublicKey {
    pay_to_address_script(&Address::new(Prefix::Testnet, Version::PubKey, &xonly(kp)))
}

fn code(a: &SilAbiArtifact, name: &str) -> Vec<u8> {
    a.contracts[name].compiled.bytecode.clone()
}

fn p2sh(a: &SilAbiArtifact, name: &str) -> ScriptPublicKey {
    pay_to_script_hash_script(&code(a, name))
}

fn pass(owner: &[u8], tier: i64, expires: i64) -> SilAbiArtifact {
    let args: Vec<ArtifactValue> = vec![
        xonly(&keypair(1)).into(),
        PRICES[0].into(),
        PRICES[1].into(),
        PRICES[2].into(),
        PERIOD.into(),
        owner.to_vec().into(),
        tier.into(),
        expires.into(),
    ];
    compile_to_sil_abi_artifact_with_options(PASS_SOURCE, &args, CompileOptions::default()).expect("LinkedPass compiles")
}

fn minter() -> SilAbiArtifact {
    let template = pass(&[0; 32], 1, 0);
    let compiled = &template.contracts["LinkedPass"].compiled;
    let (start, len) = (compiled.state_span.offset, compiled.state_span.len);
    let args: Vec<ArtifactValue> = vec![
        xonly(&keypair(1)).into(),
        PRICES[0].into(),
        PRICES[1].into(),
        PRICES[2].into(),
        PERIOD.into(),
        compiled.bytecode[..start].to_vec().into(),
        compiled.bytecode[start + len..].to_vec().into(),
        compiled.template_hash.to_vec().into(),
    ];
    compile_to_sil_abi_artifact_with_options(MINTER_SOURCE, &args, CompileOptions::default()).expect("PassMinter compiles")
}

fn sigscript(a: &SilAbiArtifact, contract: &str, entry: &str, args: &[ArtifactValue]) -> Vec<u8> {
    let mut s = encode_contract_entry_sig_script(a, contract, entry, args).unwrap();
    s.extend(ScriptBuilder::with_flags(EngineFlags::default()).add_data(&code(a, contract)).unwrap().drain());
    s
}

fn outpoint(n: u8) -> TransactionOutpoint {
    TransactionOutpoint { transaction_id: TransactionId::from_bytes([n; 32]), index: 0 }
}

fn input(n: u8, sigscript: Vec<u8>) -> TransactionInput {
    TransactionInput::new_with_compute_budget(outpoint(n), sigscript, 0, 0)
}

fn bound(value: u64, spk: ScriptPublicKey, id: Hash) -> TransactionOutput {
    TransactionOutput { value, script_public_key: spk, covenant: Some(CovenantBinding { authorizing_input: 0, covenant_id: id }) }
}

fn plain(value: u64, spk: ScriptPublicKey) -> TransactionOutput {
    TransactionOutput { value, script_public_key: spk, covenant: None }
}

/// Validates the covenant bindings (consensus) and runs input 0's script.
fn run(tx: Transaction, utxos: Vec<UtxoEntry>) -> Result<(), TxScriptError> {
    let cache = Cache::new(100);
    let reused = SigHashReusedValuesUnsync::new();
    let populated = PopulatedTransaction::new(&tx, utxos);
    let cov = CovenantsContext::from_tx(&populated).map_err(TxScriptError::from)?;
    let utxo = populated.utxo(0).unwrap();
    let mut vm = TxScriptEngine::from_transaction_input(
        &populated,
        &tx.inputs[0],
        0,
        utxo,
        EngineCtx::new(&cache).with_reused(&reused).with_covenants_ctx(&cov),
        EngineFlags { sigop_script_units: 0.into() },
    );
    vm.execute()
}

/// KASETTE_PASS_ID: the genesis of the minter from outpoint 9.
fn genesis() -> (SilAbiArtifact, Hash) {
    let m = minter();
    let out = plain(MINTER_VALUE, p2sh(&m, "PassMinter"));
    (m, covenant_id(outpoint(9), [(0u32, &out)].into_iter()))
}

#[test]
fn kasette_creates_the_minter_once() {
    let (m, id) = genesis();
    let outputs = vec![bound(MINTER_VALUE, p2sh(&m, "PassMinter"), id)];
    let tx = Transaction::new(1, vec![input(9, vec![])], outputs, 0, Default::default(), 0, vec![]);
    let utxo = UtxoEntry::new(MINTER_VALUE + 10_000, p2pk(&keypair(1)), 0, false, None);
    assert!(CovenantsContext::from_tx(&PopulatedTransaction::new(&tx, vec![utxo])).is_ok());
}

#[test]
fn nobody_can_forge_a_pass_with_the_id() {
    // A pass output claiming KASETTE_PASS_ID, authorized by an input that does
    // not carry it: consensus treats it as a genesis and the hash cannot match.
    let (_, id) = genesis();
    let forged = pass(&xonly(&keypair(2)), 3, NOW + 100 * PERIOD);
    let outputs = vec![bound(DEPOSIT, p2sh(&forged, "LinkedPass"), id)];
    let tx = Transaction::new(1, vec![input(7, vec![])], outputs, 0, Default::default(), 0, vec![]);
    let utxo = UtxoEntry::new(DEPOSIT + 10_000, p2pk(&keypair(2)), 0, false, None);
    assert!(CovenantsContext::from_tx(&PopulatedTransaction::new(&tx, vec![utxo])).is_err());
}

struct Mint {
    tier: i64,
    paid: u64,
    expires: i64,
    pass_bound: bool,
    extra_bound: bool,
    minter_spk: Option<ScriptPublicKey>,
}

fn good_mint() -> Mint {
    Mint { tier: 1, paid: PRICES[0] as u64, expires: NOW + PERIOD, pass_bound: true, extra_bound: false, minter_spk: None }
}

fn mint(m: Mint) -> Result<(), TxScriptError> {
    let (minter, id) = genesis();
    let owner = xonly(&keypair(2));
    let pass_spk = p2sh(&pass(&owner, m.tier, m.expires), "LinkedPass");
    let mut outputs = vec![
        plain(m.paid, p2pk(&keypair(1))),
        bound(MINTER_VALUE, m.minter_spk.unwrap_or_else(|| p2sh(&minter, "PassMinter")), id),
        if m.pass_bound { bound(DEPOSIT, pass_spk, id) } else { plain(DEPOSIT, pass_spk) },
    ];
    if m.extra_bound {
        outputs.push(bound(DEPOSIT, p2pk(&keypair(2)), id));
    }
    let script = sigscript(&minter, "PassMinter", "mint", &[owner.into(), m.tier.into()]);
    let tx = Transaction::new(1, vec![input(1, script), input(2, vec![])], outputs, NOW as u64, Default::default(), 0, vec![]);
    let utxos = vec![
        UtxoEntry::new(MINTER_VALUE, p2sh(&minter, "PassMinter"), 0, false, Some(id)),
        UtxoEntry::new(1_000_000_000_000, p2pk(&keypair(2)), 0, false, None),
    ];
    run(tx, utxos)
}

#[test]
fn mints_a_pass_bearing_the_id() {
    assert!(mint(good_mint()).is_ok());
    assert!(mint(Mint { tier: 3, paid: PRICES[2] as u64, ..good_mint() }).is_ok());
}

#[test]
fn mint_rejects_an_underpayment() {
    assert!(mint(Mint { paid: PRICES[0] as u64 - 1, ..good_mint() }).is_err());
    assert!(mint(Mint { tier: 3, ..good_mint() }).is_err());
}

#[test]
fn mint_rejects_a_longer_first_period() {
    assert!(mint(Mint { expires: NOW + PERIOD + 1, ..good_mint() }).is_err());
}

#[test]
fn mint_keeps_the_minter() {
    assert!(mint(Mint { minter_spk: Some(p2pk(&keypair(2))), ..good_mint() }).is_err());
}

#[test]
fn mint_creates_exactly_one_bound_pass() {
    assert!(mint(Mint { pass_bound: false, ..good_mint() }).is_err());
    assert!(mint(Mint { extra_bound: true, ..good_mint() }).is_err());
}

/// Spends a bound pass (owner seed 2, Standard, `expires`) with `entry`.
fn spend(expires: i64, entry: &str, outputs: Vec<TransactionOutput>) -> Result<(), TxScriptError> {
    let (_, id) = genesis();
    let current = pass(&xonly(&keypair(2)), 1, expires);
    let args: Vec<ArtifactValue> = if entry == "renew" { vec![1i64.into()] } else { vec![] };
    let script = sigscript(&current, "LinkedPass", entry, &args);
    let tx = Transaction::new(1, vec![input(1, script), input(2, vec![])], outputs, NOW as u64, Default::default(), 0, vec![]);
    let utxos = vec![
        UtxoEntry::new(DEPOSIT, p2sh(&current, "LinkedPass"), 0, false, Some(id)),
        UtxoEntry::new(1_000_000_000_000, p2pk(&keypair(2)), 0, false, None),
    ];
    run(tx, utxos)
}

fn renewed(expires: i64) -> ScriptPublicKey {
    p2sh(&pass(&xonly(&keypair(2)), 1, expires.max(NOW) + PERIOD), "LinkedPass")
}

#[test]
fn renew_keeps_the_id_on_the_successor() {
    let (_, id) = genesis();
    let exp = NOW + 5_000;
    assert!(spend(exp, "renew", vec![plain(PRICES[0] as u64, p2pk(&keypair(1))), bound(DEPOSIT, renewed(exp), id)]).is_ok());
}

#[test]
fn renew_cannot_drop_the_id() {
    let exp = NOW + 5_000;
    assert!(spend(exp, "renew", vec![plain(PRICES[0] as u64, p2pk(&keypair(1))), plain(DEPOSIT, renewed(exp))]).is_err());
}

#[test]
fn renew_cannot_spawn_a_second_pass() {
    let (_, id) = genesis();
    let exp = NOW + 5_000;
    let outputs = vec![plain(PRICES[0] as u64, p2pk(&keypair(1))), bound(DEPOSIT, renewed(exp), id), bound(DEPOSIT, renewed(exp), id)];
    assert!(spend(exp, "renew", outputs).is_err());
}

#[test]
fn renew_still_checks_payment_and_expiry() {
    let (_, id) = genesis();
    let exp = NOW + 5_000;
    assert!(spend(exp, "renew", vec![plain(PRICES[0] as u64 - 1, p2pk(&keypair(1))), bound(DEPOSIT, renewed(exp), id)]).is_err());
    assert!(spend(exp, "renew", vec![plain(PRICES[0] as u64, p2pk(&keypair(1))), bound(DEPOSIT, renewed(exp + 1), id)]).is_err());
}

#[test]
fn close_releases_the_deposit_and_the_id() {
    let (_, id) = genesis();
    assert!(spend(NOW, "close", vec![plain(DEPOSIT - 300_000, p2pk(&keypair(2)))]).is_ok());
    assert!(spend(NOW + 1, "close", vec![plain(DEPOSIT - 300_000, p2pk(&keypair(2)))]).is_err());
    assert!(spend(NOW, "close", vec![plain(DEPOSIT - 300_000, p2pk(&keypair(5)))]).is_err());
    assert!(spend(NOW, "close", vec![bound(DEPOSIT - 300_000, p2pk(&keypair(2)), id)]).is_err());
}

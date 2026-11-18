//! AccessPass covenant tests: the real Kaspa script engine executes the
//! compiled covenant in hand-built transactions. `cargo test` in covenants/.

use kaspa_addresses::{Address, Prefix, Version};
use kaspa_consensus_core::hashing::sighash::SigHashReusedValuesUnsync;
use kaspa_consensus_core::tx::{
    PopulatedTransaction, Transaction, TransactionId, TransactionInput, TransactionOutpoint, TransactionOutput,
    UtxoEntry, VerifiableTransaction,
};
use kaspa_txscript::caches::Cache;
use kaspa_txscript::{EngineCtx, EngineFlags, TxScriptEngine, pay_to_address_script, pay_to_script_hash_script};
use kaspa_txscript_errors::TxScriptError;
use secp256k1::{Keypair, Secp256k1, SecretKey};
use silverscript_abi::{ArtifactValue, SilAbiArtifact};
use kaspa_txscript::script_builder::ScriptBuilder;
use silverscript_abi::encode_contract_entry_sig_script;
use silverscript_lang::compiler::{CompileOptions, compile_to_sil_abi_artifact_with_options};

fn bytecode(artifact: &SilAbiArtifact) -> Vec<u8> {
    artifact.contracts["AccessPass"].compiled.bytecode.clone()
}

fn encode_entry_sig_script(artifact: &SilAbiArtifact, entry: &str, args: &[ArtifactValue]) -> Result<Vec<u8>, silverscript_abi::CodecError> {
    encode_contract_entry_sig_script(artifact, "AccessPass", entry, args)
}

fn push_redeem_script(bytecode: &[u8]) -> Vec<u8> {
    ScriptBuilder::with_flags(EngineFlags::default()).add_data(bytecode).unwrap().drain()
}

const PRICES: [i64; 3] = [15_000_000_000, 22_500_000_000, 27_500_000_000]; // 150 / 225 / 275 KAS in sompi
const PERIOD: i64 = 30 * 24 * 3600 * 10; // 30 days of DAA score at 10 BPS
const DEPOSIT: u64 = 100_000_000; // 1 KAS kept in the pass output

const SOURCE: &str = include_str!("../access_pass.sil");

fn keypair(seed: u8) -> Keypair {
    Keypair::from_secret_key(&Secp256k1::new(), &SecretKey::from_slice(&[seed; 32]).unwrap())
}

fn xonly(kp: &Keypair) -> Vec<u8> {
    kp.x_only_public_key().0.serialize().to_vec()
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
    compile_to_sil_abi_artifact_with_options(SOURCE, &args, CompileOptions::default()).expect("AccessPass compiles")
}

fn p2pk(kp: &Keypair) -> kaspa_consensus_core::tx::ScriptPublicKey {
    pay_to_address_script(&Address::new(Prefix::Testnet, Version::PubKey, &xonly(kp)))
}

fn input(n: u8, sigscript: Vec<u8>) -> TransactionInput {
    TransactionInput::new(TransactionOutpoint { transaction_id: TransactionId::from_bytes([n; 32]), index: 0 }, sigscript, 0, 1)
}

fn run(tx: Transaction, utxo: UtxoEntry) -> Result<(), TxScriptError> {
    let cache = Cache::new(100);
    let reused = SigHashReusedValuesUnsync::new();
    let populated = PopulatedTransaction::new(&tx, vec![utxo]);
    let utxo = populated.utxo(0).unwrap();
    let mut vm = TxScriptEngine::from_transaction_input(
        &populated,
        &tx.inputs[0],
        0,
        utxo,
        EngineCtx::new(&cache).with_reused(&reused),
        EngineFlags::default(),
    );
    vm.execute()
}

struct Renew {
    lock_time: u64,
    new_tier: i64,
    paid: u64,
    treasury: Keypair,
    next_owner: Vec<u8>,
    next_expires: i64,
    next_value: u64,
}

/// Renews a pass (owner seed 2, Standard, expiring at `expires`).
fn renew(expires: i64, r: Renew) -> Result<(), TxScriptError> {
    let owner = xonly(&keypair(2));
    let current = pass(&owner, 1, expires);
    let next = pass(&r.next_owner, r.new_tier, r.next_expires);
    let mut sigscript = encode_entry_sig_script(&current, "renew", &[r.new_tier.into()]).unwrap();
    sigscript.extend(push_redeem_script(&bytecode(&current)));
    let outputs = vec![
        TransactionOutput { value: r.paid, script_public_key: p2pk(&r.treasury), covenant: None },
        TransactionOutput { value: r.next_value, script_public_key: pay_to_script_hash_script(&bytecode(&next)), covenant: None },
    ];
    let tx = Transaction::new(0, vec![input(1, sigscript)], outputs, r.lock_time, Default::default(), 0, vec![]);
    run(tx, UtxoEntry::new(DEPOSIT, pay_to_script_hash_script(&bytecode(&current)), 0, false, None))
}

const NOW: i64 = 600_000_000;

fn good(expires: i64) -> Renew {
    Renew {
        lock_time: NOW as u64,
        new_tier: 1,
        paid: PRICES[0] as u64,
        treasury: keypair(1),
        next_owner: xonly(&keypair(2)),
        next_expires: expires.max(NOW) + PERIOD,
        next_value: DEPOSIT,
    }
}

#[test]
fn renews_an_expired_pass_from_now() {
    assert!(renew(NOW - 1_000, good(NOW - 1_000)).is_ok());
}

#[test]
fn renews_an_active_pass_from_its_expiry() {
    let expires = NOW + 5_000_000;
    assert!(renew(expires, good(expires)).is_ok());
}

#[test]
fn upgrades_the_tier_when_the_higher_price_is_paid() {
    assert!(renew(NOW, Renew { new_tier: 3, paid: PRICES[2] as u64, ..good(NOW) }).is_ok());
    assert!(renew(NOW, Renew { new_tier: 3, paid: PRICES[0] as u64, ..good(NOW) }).is_err());
}

#[test]
fn rejects_an_underpayment() {
    assert!(renew(NOW, Renew { paid: PRICES[0] as u64 - 1, ..good(NOW) }).is_err());
}

#[test]
fn rejects_a_payment_to_another_address() {
    assert!(renew(NOW, Renew { treasury: keypair(9), ..good(NOW) }).is_err());
}

#[test]
fn rejects_a_longer_expiry() {
    assert!(renew(NOW, Renew { next_expires: NOW + PERIOD + 1, ..good(NOW) }).is_err());
}

#[test]
fn rejects_a_change_of_owner() {
    assert!(renew(NOW, Renew { next_owner: xonly(&keypair(7)), ..good(NOW) }).is_err());
}

#[test]
fn rejects_an_unknown_tier() {
    assert!(renew(NOW, Renew { new_tier: 4, paid: PRICES[2] as u64, ..good(NOW) }).is_err());
    assert!(renew(NOW, Renew { new_tier: 0, ..good(NOW) }).is_err());
}

#[test]
fn rejects_taking_the_deposit() {
    assert!(renew(NOW, Renew { next_value: DEPOSIT - 1, ..good(NOW) }).is_err());
}

/// Closes a pass of owner seed 2 expiring at `expires`: the deposit minus `fee` goes to `to`.
fn close(expires: i64, lock_time: u64, to: &Keypair, fee: u64) -> Result<(), TxScriptError> {
    let current = pass(&xonly(&keypair(2)), 1, expires);
    let mut sigscript = encode_entry_sig_script(&current, "close", &[]).unwrap();
    sigscript.extend(push_redeem_script(&bytecode(&current)));
    let outputs = vec![TransactionOutput { value: DEPOSIT - fee, script_public_key: p2pk(to), covenant: None }];
    let tx = Transaction::new(0, vec![input(1, sigscript)], outputs, lock_time, Default::default(), 0, vec![]);
    run(tx, UtxoEntry::new(DEPOSIT, pay_to_script_hash_script(&bytecode(&current)), 0, false, None))
}

#[test]
fn closes_an_expired_pass_to_its_owner() {
    assert!(close(NOW, NOW as u64, &keypair(2), 200_000).is_ok());
}

#[test]
fn cannot_close_an_active_pass() {
    assert!(close(NOW + 1, NOW as u64, &keypair(2), 200_000).is_err());
}

#[test]
fn close_pays_only_the_owner() {
    assert!(close(NOW, NOW as u64, &keypair(5), 200_000).is_err());
}

#[test]
fn close_caps_the_fee() {
    assert!(close(NOW, NOW as u64, &keypair(2), 1_000_000).is_ok());
    assert!(close(NOW, NOW as u64, &keypair(2), 1_000_001).is_err());
}

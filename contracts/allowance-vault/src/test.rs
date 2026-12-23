#![cfg(test)]

use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token,
    xdr::{LedgerEntryData, ScAddress},
    Address, Env,
};

use crate::{AllowanceVault, AllowanceVaultClient, Error};

const UNIT: i128 = 10_000_000; // 1 USDC at 7 decimals

struct Fixture {
    env: Env,
    client: AllowanceVaultClient<'static>,
    token_client: token::Client<'static>,
    owner: Address,
    agent: Address,
}

fn setup() -> Fixture {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|info| {
        info.timestamp = 1_800_000_000;
    });

    let owner = Address::generate(&env);
    let agent = Address::generate(&env);

    let token_admin = Address::generate(&env);
    let token_contract = env.register_stellar_asset_contract_v2(token_admin);
    let token_address = token_contract.address();
    let token_client = token::Client::new(&env, &token_address);
    let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
    token_admin_client.mint(&owner, &(100 * UNIT));

    let contract_id = env.register(AllowanceVault, ());
    let client = AllowanceVaultClient::new(&env, &contract_id);
    client.init(&owner, &token_address);

    Fixture {
        env,
        client,
        token_client,
        owner,
        agent,
    }
}

fn funded() -> Fixture {
    let fixture = setup();
    fixture.client.deposit(&fixture.owner, &(10 * UNIT));
    fixture
        .client
        .set_agent(&fixture.agent, &(UNIT / 2), &UNIT);
    fixture
}

#[test]
fn init_twice_fails() {
    let fixture = setup();
    let result = fixture
        .client
        .try_init(&fixture.owner, &fixture.token_client.address);
    assert_eq!(result, Err(Ok(Error::AlreadyInitialized)));
}

#[test]
fn deposit_increases_balance() {
    let fixture = setup();
    assert_eq!(fixture.client.balance(), 0);
    fixture.client.deposit(&fixture.owner, &(10 * UNIT));
    assert_eq!(fixture.client.balance(), 10 * UNIT);
}

#[test]
fn draw_within_caps_moves_funds_to_agent() {
    let fixture = funded();
    fixture.client.draw(&fixture.agent, &(UNIT / 4));
    assert_eq!(fixture.token_client.balance(&fixture.agent), UNIT / 4);
    assert_eq!(fixture.client.balance(), 10 * UNIT - UNIT / 4);
    assert_eq!(fixture.client.spent_today(&fixture.agent), UNIT / 4);
}

#[test]
fn draw_above_per_draw_max_fails() {
    let fixture = funded();
    let result = fixture.client.try_draw(&fixture.agent, &(UNIT * 3 / 4));
    assert_eq!(result, Err(Ok(Error::OverPerDrawMax)));
}

#[test]
fn second_draw_exceeding_daily_cap_fails() {
    let fixture = funded();
    fixture.client.draw(&fixture.agent, &(UNIT / 2));
    fixture.client.draw(&fixture.agent, &(UNIT / 2));
    let result = fixture.client.try_draw(&fixture.agent, &1);
    assert_eq!(result, Err(Ok(Error::OverDailyCap)));
}

#[test]
fn cap_resets_next_utc_day() {
    let fixture = funded();
    fixture.client.draw(&fixture.agent, &(UNIT / 2));
    fixture.client.draw(&fixture.agent, &(UNIT / 2));
    assert_eq!(
        fixture.client.try_draw(&fixture.agent, &1),
        Err(Ok(Error::OverDailyCap))
    );

    fixture.env.ledger().with_mut(|info| {
        info.timestamp += 86_400;
    });
    assert_eq!(fixture.client.spent_today(&fixture.agent), 0);
    fixture.client.draw(&fixture.agent, &(UNIT / 2));
    assert_eq!(fixture.client.spent_today(&fixture.agent), UNIT / 2);
}

/// Storage entries the vault contract itself holds: its instance plus its records.
fn vault_entries(fixture: &Fixture) -> usize {
    let vault = ScAddress::from(&fixture.client.address);
    fixture
        .env
        .to_ledger_snapshot()
        .entries()
        .into_iter()
        .filter(|(_, (entry, _))| match &entry.data {
            LedgerEntryData::ContractData(data) => data.contract == vault,
            _ => false,
        })
        .count()
}

#[test]
fn a_new_day_adds_no_storage_entry() {
    // Every new storage entry pays rent up front. On testnet, a new entry
    // per agent per day cost 5.69 XLM. The day's total lives in the agent's
    // own record, so a draw on a new UTC day writes no new entry.
    let fixture = funded();
    fixture.client.draw(&fixture.agent, &(UNIT / 4));
    let after_day_one = vault_entries(&fixture);

    fixture.env.ledger().with_mut(|info| {
        info.timestamp += 86_400;
    });
    fixture.client.draw(&fixture.agent, &(UNIT / 4));
    assert_eq!(vault_entries(&fixture), after_day_one);
    assert_eq!(fixture.client.spent_today(&fixture.agent), UNIT / 4);
}

#[test]
fn changing_caps_keeps_todays_spend() {
    let fixture = funded();
    fixture.client.draw(&fixture.agent, &(UNIT / 2));
    fixture
        .client
        .set_agent(&fixture.agent, &(UNIT / 2), &(UNIT * 3 / 4));
    assert_eq!(fixture.client.spent_today(&fixture.agent), UNIT / 2);
    assert_eq!(
        fixture.client.try_draw(&fixture.agent, &(UNIT / 2)),
        Err(Ok(Error::OverDailyCap))
    );
    fixture.client.draw(&fixture.agent, &(UNIT / 4));
    assert_eq!(fixture.client.spent_today(&fixture.agent), UNIT * 3 / 4);
}

#[test]
fn revoke_blocks_further_draws() {
    let fixture = funded();
    fixture.client.revoke(&fixture.agent);
    let result = fixture.client.try_draw(&fixture.agent, &(UNIT / 4));
    assert_eq!(result, Err(Ok(Error::AgentNotActive)));
}

#[test]
fn unknown_agent_cannot_draw() {
    let fixture = funded();
    let stranger = Address::generate(&fixture.env);
    let result = fixture.client.try_draw(&stranger, &(UNIT / 4));
    assert_eq!(result, Err(Ok(Error::AgentNotActive)));
}

#[test]
fn only_owner_can_set_agent_and_withdraw() {
    let fixture = funded();
    fixture.env.set_auths(&[]);

    let set_result = fixture
        .client
        .try_set_agent(&fixture.agent, &UNIT, &UNIT);
    assert!(set_result.is_err());

    let withdraw_result = fixture.client.try_withdraw(&UNIT);
    assert!(withdraw_result.is_err());
}

#[test]
fn draw_fails_with_insufficient_vault_balance() {
    let fixture = setup();
    // Caps allow the draw, but the vault holds less than the amount.
    fixture.client.deposit(&fixture.owner, &(UNIT / 10));
    fixture
        .client
        .set_agent(&fixture.agent, &(UNIT / 2), &UNIT);
    let result = fixture.client.try_draw(&fixture.agent, &(UNIT / 4));
    assert_eq!(result, Err(Ok(Error::InsufficientVaultBalance)));
}

#[test]
fn withdraw_returns_funds_to_owner() {
    let fixture = funded();
    let owner_before = fixture.token_client.balance(&fixture.owner);
    fixture.client.withdraw(&(3 * UNIT));
    assert_eq!(fixture.client.balance(), 7 * UNIT);
    assert_eq!(
        fixture.token_client.balance(&fixture.owner),
        owner_before + 3 * UNIT
    );
}

#[test]
fn invalid_amounts_are_rejected() {
    let fixture = funded();
    assert_eq!(
        fixture.client.try_draw(&fixture.agent, &0),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        fixture.client.try_deposit(&fixture.owner, &-1),
        Err(Ok(Error::InvalidAmount))
    );
    // per_draw_max above daily_cap is a configuration error.
    assert_eq!(
        fixture.client.try_set_agent(&fixture.agent, &UNIT, &(UNIT / 2)),
        Err(Ok(Error::InvalidAmount))
    );
}

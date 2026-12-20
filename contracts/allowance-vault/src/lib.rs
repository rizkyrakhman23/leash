#![no_std]

//! Allowance vault: an on-chain cap on what an agent key can draw from a
//! treasury. The owner deposits one token (the USDC SAC) and configures a
//! per-draw maximum and a UTC-daily cap per agent. Agents can only draw to
//! themselves. Unaudited, testnet only.

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, token, Address, Env,
};

const DAY_SECONDS: u64 = 86_400;
// About 30 days of ledgers at roughly 5 seconds per ledger.
const TTL_THRESHOLD: u32 = 259_200;
const TTL_EXTEND: u32 = 518_400;

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Owner,
    Token,
    Agent(Address),
    Spent(Address, u64),
}

#[contracttype]
#[derive(Clone)]
pub struct AgentConfig {
    pub active: bool,
    pub per_draw_max: i128,
    pub daily_cap: i128,
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Error {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidAmount = 3,
    AgentNotActive = 4,
    OverPerDrawMax = 5,
    OverDailyCap = 6,
    InsufficientVaultBalance = 7,
}

#[contract]
pub struct AllowanceVault;

fn owner(env: &Env) -> Result<Address, Error> {
    env.storage()
        .instance()
        .get(&DataKey::Owner)
        .ok_or(Error::NotInitialized)
}

fn token_address(env: &Env) -> Result<Address, Error> {
    env.storage()
        .instance()
        .get(&DataKey::Token)
        .ok_or(Error::NotInitialized)
}

fn extend_instance_ttl(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
}

fn day_index(env: &Env) -> u64 {
    env.ledger().timestamp() / DAY_SECONDS
}

#[contractimpl]
impl AllowanceVault {
    pub fn init(env: Env, owner: Address, token: Address) -> Result<(), Error> {
        if env.storage().instance().has(&DataKey::Owner) {
            return Err(Error::AlreadyInitialized);
        }
        owner.require_auth();
        env.storage().instance().set(&DataKey::Owner, &owner);
        env.storage().instance().set(&DataKey::Token, &token);
        extend_instance_ttl(&env);
        Ok(())
    }

    pub fn deposit(env: Env, from: Address, amount: i128) -> Result<(), Error> {
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let token_addr = token_address(&env)?;
        from.require_auth();
        let client = token::Client::new(&env, &token_addr);
        client.transfer(&from, &env.current_contract_address(), &amount);
        extend_instance_ttl(&env);
        env.events()
            .publish((symbol_short!("deposit"), from), amount);
        Ok(())
    }

    pub fn withdraw(env: Env, amount: i128) -> Result<(), Error> {
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let owner_addr = owner(&env)?;
        owner_addr.require_auth();
        let token_addr = token_address(&env)?;
        let client = token::Client::new(&env, &token_addr);
        if client.balance(&env.current_contract_address()) < amount {
            return Err(Error::InsufficientVaultBalance);
        }
        client.transfer(&env.current_contract_address(), &owner_addr, &amount);
        extend_instance_ttl(&env);
        env.events()
            .publish((symbol_short!("withdraw"),), amount);
        Ok(())
    }

    pub fn set_agent(
        env: Env,
        agent: Address,
        per_draw_max: i128,
        daily_cap: i128,
    ) -> Result<(), Error> {
        let owner_addr = owner(&env)?;
        owner_addr.require_auth();
        if per_draw_max <= 0 || daily_cap <= 0 || per_draw_max > daily_cap {
            return Err(Error::InvalidAmount);
        }
        let config = AgentConfig {
            active: true,
            per_draw_max,
            daily_cap,
        };
        let key = DataKey::Agent(agent.clone());
        env.storage().persistent().set(&key, &config);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        extend_instance_ttl(&env);
        env.events().publish(
            (symbol_short!("agent_set"), agent),
            (per_draw_max, daily_cap),
        );
        Ok(())
    }

    pub fn revoke(env: Env, agent: Address) -> Result<(), Error> {
        let owner_addr = owner(&env)?;
        owner_addr.require_auth();
        let key = DataKey::Agent(agent.clone());
        let mut config: AgentConfig = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::AgentNotActive)?;
        config.active = false;
        env.storage().persistent().set(&key, &config);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        extend_instance_ttl(&env);
        env.events()
            .publish((symbol_short!("revoked"), agent), ());
        Ok(())
    }

    pub fn draw(env: Env, agent: Address, amount: i128) -> Result<(), Error> {
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        agent.require_auth();
        let token_addr = token_address(&env)?;

        let config: AgentConfig = env
            .storage()
            .persistent()
            .get(&DataKey::Agent(agent.clone()))
            .ok_or(Error::AgentNotActive)?;
        if !config.active {
            return Err(Error::AgentNotActive);
        }
        if amount > config.per_draw_max {
            return Err(Error::OverPerDrawMax);
        }

        let today = day_index(&env);
        let spent_key = DataKey::Spent(agent.clone(), today);
        let spent: i128 = env.storage().persistent().get(&spent_key).unwrap_or(0);
        let new_spent = spent
            .checked_add(amount)
            .ok_or(Error::InvalidAmount)?;
        if new_spent > config.daily_cap {
            return Err(Error::OverDailyCap);
        }

        let client = token::Client::new(&env, &token_addr);
        if client.balance(&env.current_contract_address()) < amount {
            return Err(Error::InsufficientVaultBalance);
        }

        // Record the spend before transferring, so a failed transfer cannot
        // be retried against an unrecorded allowance. The whole invocation
        // is atomic on-chain either way.
        env.storage().persistent().set(&spent_key, &new_spent);
        env.storage()
            .persistent()
            .extend_ttl(&spent_key, TTL_THRESHOLD, TTL_EXTEND);

        client.transfer(&env.current_contract_address(), &agent, &amount);
        extend_instance_ttl(&env);
        env.events()
            .publish((symbol_short!("draw"), agent), (amount, today));
        Ok(())
    }

    pub fn get_agent(env: Env, agent: Address) -> Option<AgentConfig> {
        env.storage().persistent().get(&DataKey::Agent(agent))
    }

    pub fn spent_today(env: Env, agent: Address) -> i128 {
        let key = DataKey::Spent(agent, day_index(&env));
        env.storage().persistent().get(&key).unwrap_or(0)
    }

    pub fn balance(env: Env) -> i128 {
        match token_address(&env) {
            Ok(token_addr) => {
                let client = token::Client::new(&env, &token_addr);
                client.balance(&env.current_contract_address())
            }
            Err(_) => 0,
        }
    }
}

#[cfg(test)]
mod test;

//! fx_oracle: a minimal SEP-40 price feed for currencies that public testnet
//! feeds do not carry (rupiah). The read interface matches SEP-40 as
//! implemented by Reflector, so a program can point at either.
//!
//! One account (the publisher) posts prices. Each price is stamped with the
//! ledger time at which it was posted.
#![no_std]

#[cfg(test)]
mod test;

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, Address,
    Env, Symbol, Vec,
};

const DAY_IN_LEDGERS: u32 = 17_280;
const BUMP_THRESHOLD: u32 = 7 * DAY_IN_LEDGERS;
const BUMP_TO: u32 = 30 * DAY_IN_LEDGERS;

/// SEP-40 asset identifier.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

/// SEP-40 price record: `price` scaled by `10^decimals()`, `timestamp` in seconds.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Meta {
    pub publisher: Address,
    pub base: Asset,
    pub decimals: u32,
    pub resolution: u32,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Meta,
    Assets,
    Price(Asset),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    InvalidPrice = 1,
    InvalidDecimals = 2,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PricePosted {
    #[topic]
    pub asset: Asset,
    pub price: i128,
    pub timestamp: u64,
}

#[contract]
pub struct FxOracle;

#[contractimpl]
impl FxOracle {
    pub fn __constructor(
        env: Env,
        publisher: Address,
        base: Asset,
        decimals: u32,
        resolution: u32,
    ) {
        if decimals > 30 {
            panic_with_error!(&env, Error::InvalidDecimals);
        }
        let meta = Meta {
            publisher,
            base,
            decimals,
            resolution,
        };
        env.storage().instance().set(&DataKey::Meta, &meta);
        env.storage()
            .instance()
            .set(&DataKey::Assets, &Vec::<Asset>::new(&env));
        bump(&env);
    }

    /// Publisher only. Records `price` for `asset` at the current ledger time.
    pub fn set_price(env: Env, asset: Asset, price: i128) -> Result<u64, Error> {
        meta(&env).publisher.require_auth();
        if price <= 0 {
            return Err(Error::InvalidPrice);
        }
        let timestamp = env.ledger().timestamp();
        let instance = env.storage().instance();
        let mut assets: Vec<Asset> = instance.get(&DataKey::Assets).unwrap();
        if !assets.contains(&asset) {
            assets.push_back(asset.clone());
            instance.set(&DataKey::Assets, &assets);
        }
        instance.set(
            &DataKey::Price(asset.clone()),
            &PriceData { price, timestamp },
        );
        bump(&env);
        PricePosted {
            asset,
            price,
            timestamp,
        }
        .publish(&env);
        Ok(timestamp)
    }

    // SEP-40 read interface.

    pub fn base(env: Env) -> Asset {
        meta(&env).base
    }

    pub fn assets(env: Env) -> Vec<Asset> {
        env.storage().instance().get(&DataKey::Assets).unwrap()
    }

    pub fn decimals(env: Env) -> u32 {
        meta(&env).decimals
    }

    /// Seconds between expected updates.
    pub fn resolution(env: Env) -> u32 {
        meta(&env).resolution
    }

    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        env.storage().instance().get(&DataKey::Price(asset))
    }

    /// The price recorded at exactly `timestamp`. Only the latest price is
    /// kept, so older timestamps return `None`.
    pub fn price(env: Env, asset: Asset, timestamp: u64) -> Option<PriceData> {
        Self::lastprice(env, asset).filter(|p| p.timestamp == timestamp)
    }

    /// Up to `records` most recent prices. Only the latest is kept.
    pub fn prices(env: Env, asset: Asset, records: u32) -> Option<Vec<PriceData>> {
        if records == 0 {
            return None;
        }
        Self::lastprice(env.clone(), asset).map(|p| Vec::from_array(&env, [p]))
    }

    pub fn publisher(env: Env) -> Address {
        meta(&env).publisher
    }
}

fn meta(env: &Env) -> Meta {
    env.storage().instance().get(&DataKey::Meta).unwrap()
}

fn bump(env: &Env) {
    env.storage().instance().extend_ttl(BUMP_THRESHOLD, BUMP_TO);
}

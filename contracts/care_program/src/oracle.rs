//! Tariffs are set in a fiat currency (rupiah) and converted to token units at
//! payment time through a SEP-40 price oracle. The types and method names match
//! SEP-40 as implemented by Reflector, so any SEP-40 feed whose base asset is the
//! token's currency (USD for a dollar token) can be used.

use crate::Error;
use soroban_sdk::{contractclient, contracttype, Address, Env, Symbol};

/// SEP-40 asset identifier.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

/// SEP-40 price record: `price` is the asset's price in the oracle's base
/// asset, scaled by `10^decimals()`; `timestamp` is in seconds.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

#[allow(dead_code)]
#[contractclient(name = "OracleClient")]
pub trait PriceOracle {
    fn decimals(env: Env) -> u32;
    fn lastprice(env: Env, asset: Asset) -> Option<PriceData>;
}

/// The oracle's current price for `fiat`, rejected if missing, non-positive or
/// older than `max_age` seconds.
pub(crate) fn fresh_price(
    env: &Env,
    oracle: &Address,
    fiat: &Symbol,
    max_age: u64,
) -> Result<(PriceData, u32), Error> {
    let client = OracleClient::new(env, oracle);
    let price = match client.try_lastprice(&Asset::Other(fiat.clone())) {
        Ok(Ok(Some(p))) if p.price > 0 => p,
        _ => return Err(Error::PriceUnavailable),
    };
    let decimals = match client.try_decimals() {
        Ok(Ok(d)) if d <= 30 => d,
        _ => return Err(Error::PriceUnavailable),
    };
    let now = env.ledger().timestamp();
    if price.timestamp > now || now - price.timestamp > max_age {
        return Err(Error::StalePrice);
    }
    Ok((price, decimals))
}

/// Converts a whole-unit fiat amount to token base units, rounding down:
/// `fiat * price * 10^token_decimals / 10^oracle_decimals`.
pub(crate) fn fiat_to_token(
    fiat_amount: i128,
    price: &PriceData,
    oracle_decimals: u32,
    token_decimals: u32,
) -> Result<i128, Error> {
    let scale_token = 10i128
        .checked_pow(token_decimals)
        .ok_or(Error::PriceUnavailable)?;
    let scale_oracle = 10i128
        .checked_pow(oracle_decimals)
        .ok_or(Error::PriceUnavailable)?;
    fiat_amount
        .checked_mul(price.price)
        .and_then(|v| v.checked_mul(scale_token))
        .map(|v| v / scale_oracle)
        .ok_or(Error::PriceUnavailable)
}

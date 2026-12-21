extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger as _, MockAuth, MockAuthInvoke},
    IntoVal,
};

fn setup(env: &Env) -> (FxOracleClient<'_>, Address) {
    env.ledger().set_timestamp(1_797_800_000);
    let publisher = Address::generate(env);
    let id = env.register(
        FxOracle,
        (
            publisher.clone(),
            Asset::Other(Symbol::new(env, "USD")),
            14_u32,
            86_400_u32,
        ),
    );
    (FxOracleClient::new(env, &id), publisher)
}

fn idr(env: &Env) -> Asset {
    Asset::Other(Symbol::new(env, "IDR"))
}

#[test]
fn publisher_posts_and_anyone_reads_sep40() {
    let env = Env::default();
    let (oracle, publisher) = setup(&env);
    assert_eq!(oracle.base(), Asset::Other(Symbol::new(&env, "USD")));
    assert_eq!(oracle.decimals(), 14);
    assert_eq!(oracle.resolution(), 86_400);
    assert_eq!(oracle.lastprice(&idr(&env)), None);

    env.mock_all_auths();
    assert_eq!(oracle.set_price(&idr(&env), &6_000_000_000), 1_797_800_000);
    assert_eq!(env.auths()[0].0, publisher);
    let expected = PriceData {
        price: 6_000_000_000,
        timestamp: 1_797_800_000,
    };
    assert_eq!(oracle.lastprice(&idr(&env)), Some(expected.clone()));
    assert_eq!(
        oracle.price(&idr(&env), &1_797_800_000),
        Some(expected.clone())
    );
    assert_eq!(oracle.price(&idr(&env), &1), None);
    assert_eq!(
        oracle.prices(&idr(&env), &5),
        Some(Vec::from_array(&env, [expected]))
    );
    assert_eq!(oracle.assets(), Vec::from_array(&env, [idr(&env)]));

    // A later update replaces the price and keeps one asset entry.
    env.ledger().set_timestamp(1_797_900_000);
    oracle.set_price(&idr(&env), &6_100_000_000);
    assert_eq!(
        oracle.lastprice(&idr(&env)).unwrap().timestamp,
        1_797_900_000
    );
    assert_eq!(oracle.assets().len(), 1);
}

#[test]
fn only_the_publisher_posts_positive_prices() {
    let env = Env::default();
    let (oracle, _) = setup(&env);
    let attacker = Address::generate(&env);
    let result = oracle
        .mock_auths(&[MockAuth {
            address: &attacker,
            invoke: &MockAuthInvoke {
                contract: &oracle.address,
                fn_name: "set_price",
                args: (idr(&env), 1_i128).into_val(&env),
                sub_invokes: &[],
            },
        }])
        .try_set_price(&idr(&env), &1);
    assert!(result.is_err());
    assert_eq!(oracle.lastprice(&idr(&env)), None);

    env.mock_all_auths();
    assert_eq!(
        oracle.try_set_price(&idr(&env), &0),
        Err(Ok(Error::InvalidPrice))
    );
}

//! Binance aggregate trades. Buyer maker=true means an aggressive sell at the bid.
//! https://developers.binance.com/docs/binance-spot-api-docs/rest-api/market-data-endpoints
use crate::market::footprint::ExecutedTrade;
use serde::Deserialize;
#[derive(Deserialize)]
struct AggTrade {
    a: i64,
    #[serde(rename = "T")]
    time: i64,
    p: String,
    q: String,
    m: bool,
}
pub fn parse_page(value: serde_json::Value) -> Result<Vec<ExecutedTrade>, String> {
    let rows: Vec<AggTrade> = serde_json::from_value(value).map_err(|e| e.to_string())?;
    let out = rows
        .into_iter()
        .map(|r| {
            let price = r.p.parse::<f64>().map_err(|e| e.to_string())?;
            let quantity = r.q.parse::<f64>().map_err(|e| e.to_string())?;
            if r.a < 0
                || r.time < 0
                || !price.is_finite()
                || price <= 0.0
                || !quantity.is_finite()
                || quantity <= 0.0
            {
                return Err("invalid aggregate trade".into());
            }
            Ok(ExecutedTrade {
                id: r.a,
                time: r.time,
                price,
                quantity,
                sell: r.m,
            })
        })
        .collect::<Result<Vec<_>, String>>()?;
    if out
        .windows(2)
        .any(|w| w[1].id <= w[0].id || w[1].time < w[0].time)
    {
        return Err("unordered aggregate trade history".into());
    }
    Ok(out)
}
pub async fn fetch_page(
    http: &reqwest::Client,
    symbol: &str,
    cursor: Option<i64>,
    start: i64,
    end: i64,
) -> Result<Vec<ExecutedTrade>, String> {
    let mut query = vec![("symbol", symbol.to_string()), ("limit", "1000".into())];
    if let Some(id) = cursor {
        query.push(("fromId", id.to_string()));
    } else {
        query.push(("startTime", start.to_string()));
        query.push(("endTime", (end - 1).to_string()));
    }
    let response = http
        .get("https://api.binance.com/api/v3/aggTrades")
        .query(&query)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!(
            "Binance trade history unavailable (HTTP {})",
            response.status()
        ));
    }
    parse_page(response.json().await.map_err(|e| e.to_string())?)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn buyer_maker_is_sell_at_bid_not_buy_at_ask() {
        let trades = parse_page(serde_json::json!([
            {"a":10,"T":1000,"p":"100.25","q":"2.5","m":true},
            {"a":11,"T":1000,"p":"100.50","q":"3.0","m":false}
        ]))
        .unwrap();
        assert!(trades[0].sell);
        assert!(!trades[1].sell);
        assert_eq!(trades[0].price, 100.25);
        assert_eq!(trades[0].quantity, 2.5);
    }
    #[test]
    fn invalid_and_reordered_prints_are_rejected() {
        assert!(
            parse_page(serde_json::json!([{"a":1,"T":1000,"p":"NaN","q":"1","m":true}])).is_err()
        );
        assert!(
            parse_page(serde_json::json!([
                {"a":2,"T":1000,"p":"100","q":"1","m":true},
                {"a":1,"T":1000,"p":"100","q":"1","m":false}
            ]))
            .is_err()
        );
    }
}

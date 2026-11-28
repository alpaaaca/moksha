"""The datasets this project writes, each declared once: steps name them in
output=, pipelines in subscribe= and ctx.latest_version."""

import moksha as mk

orders = mk.Dataset("raw.orders", partition="day")
daily_revenue = mk.Dataset("mart.daily_revenue", partition="day")
report = mk.Dataset("reports.revenue", partition="day")

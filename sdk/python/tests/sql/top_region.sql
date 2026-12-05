select region, revenue
from {{ input("revenue") }}
where revenue >= {{ min_revenue }}
order by revenue desc
limit 1

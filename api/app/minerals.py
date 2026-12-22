"""Mineral conversion and royalty configuration for L2 reconciliation (plan section 6.6).

PLACEHOLDER values. Bulk densities are the plan's indicative figures; royalty rates are round demo
numbers, not the current MMDR Second Schedule or Maharashtra GR rates. Replace them with values
DGM supplies before showing any rupee figure as real. Every output that uses them says so.
"""
PLACEHOLDER_NOTE = ("Placeholder bulk densities and royalty rates for the demo; replace with current "
                    "DGM / GR values before use.")

MINERALS = {
    # mineral: bulk density (t per m3 in situ), royalty (INR per tonne)
    "coal": {"bulk_density_t_m3": 1.4, "royalty_inr_per_t": 150.0},
    "limestone": {"bulk_density_t_m3": 2.5, "royalty_inr_per_t": 90.0},
    "iron ore": {"bulk_density_t_m3": 3.2, "royalty_inr_per_t": 300.0},
    "manganese ore": {"bulk_density_t_m3": 3.5, "royalty_inr_per_t": 250.0},
    "sand": {"bulk_density_t_m3": 1.6, "royalty_inr_per_t": 130.0},
}
BRASS_M3 = 2.83  # 1 brass = 100 cubic feet


def mineral_config(mineral: str) -> dict:
    if mineral not in MINERALS:
        raise KeyError(f"No conversion configured for mineral {mineral!r}.")
    return {"mineral": mineral, **MINERALS[mineral], "placeholder": True, "note": PLACEHOLDER_NOTE}

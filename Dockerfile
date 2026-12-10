FROM apache/airflow:2.9.3-python3.10@sha256:1f395499be0fbc834e0a8a634754715a3938b08ca161b11cf9c837e4372aa9d2 AS runtime

# The pinned base already provides curl for the webserver healthcheck.
# Native Python dependencies use wheels; no extra compiler/GDAL CLI is needed.
USER airflow
# Copy requirements and install python packages
COPY requirements.txt /requirements.txt
# requirements.txt also pins apache-airflow to the base image version.
RUN pip install --no-cache-dir --only-binary=:all: --require-hashes -r /requirements.txt \
    && pip check

# Test tools and synthetic fixtures never enter the runtime target.
FROM runtime AS test
USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgomp1 \
    && rm -rf /var/lib/apt/lists/*
USER airflow
COPY requirements-dev.txt requirements-forecast-test.txt /
RUN pip install --no-cache-dir --only-binary=:all: --require-hashes \
    -r /requirements-dev.txt -r /requirements-forecast-test.txt \
    && pip check
WORKDIR /workspace
COPY api/ ./api/
COPY scripts/ ./scripts/
COPY dags/ ./dags/
COPY sql/init_dwh_schema.sql ./sql/init_dwh_schema.sql
COPY sql/02_olap_views.sql ./sql/02_olap_views.sql
COPY sql/03_station_daily_rain.sql ./sql/03_station_daily_rain.sql
COPY sql/04_predictions.sql ./sql/04_predictions.sql
COPY sql/05_metadata_corrections.sql ./sql/05_metadata_corrections.sql
COPY sql/06_olap_cubes.sql ./sql/06_olap_cubes.sql
COPY tests/ ./tests/
COPY pyproject.toml ./pyproject.toml
ENV WEATHER_TESTING=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    AIRFLOW__CORE__LOAD_EXAMPLES=false \
    AIRFLOW__DATABASE__SQL_ALCHEMY_CONN=sqlite:////tmp/weather-test-airflow.db
ENTRYPOINT ["python", "-m", "pytest"]
CMD ["-m", "not integration"]

# Demo script (3 min 05 s)

Narration of `demo.mp4`, with start times.

## 0:00 Real-Time Traffic Analytics on AWS

This is our real-time traffic platform, running live on AWS. It measures congestion in Los Angeles, predicts it one hour ahead, and explains it in plain language. The data is the METR-LA dataset, replayed as if it were happening now.

## 0:19 The whole path, from reading to advice

Here is the whole path. One stream feeds a live path and an archive, followed by a forecasting model and an AI agent. A single SAM template creates the stack.

## 0:31 Producing the readings

First, EventBridge Scheduler starts the producer Lambda every five minutes. It publishes one reading for each of our fifty sensors.

## 0:42 Streaming the readings

The readings enter Kinesis Data Streams. It delivers the same stream to two consumers: the live processor, and the archive.

## 0:52 Measuring congestion

The congestion Lambda compares each speed with the free-flow speed. It assigns a level, from free to severe, and raises an event when a road becomes heavy or severe.

## 1:04 Storing the live state

DynamoDB stores the latest state, the recent history, and the forecasts. This is a real item, read from our table just before this recording.

## 1:15 Archiving every reading

In parallel, Firehose writes every raw reading to Amazon S3, organised by date and hour.

## 1:23 Querying the history

A Glue job is deployed to turn new data into clean tables. Athena already queries the history with SQL. Here, five PM is the most congested hour of the day.

## 1:36 Predicting 15, 30 and 60 minutes ahead

A scheduled Lambda then runs our XGBoost model, for fifteen, thirty and sixty minutes ahead. On test data, it beats both simple baselines at every horizon.

## 1:49 Live dashboard: Overview

Now the live dashboard, hosted on S3 and fed by API Gateway. The overview shows the share of congested road, its trend and forecast, the longest delays, and the latest alerts.

## 2:04 Live dashboard: Map

On the map, each point is a sensor. We can go back in time, or jump to the forecast, thirty and then sixty minutes ahead. Selecting a sensor shows its travel time and prediction.

## 2:18 Live dashboard: Roads

The roads page ranks the segments by delay, with a filter and a search.

## 2:24 Live dashboard: Alerts

When a road becomes congested, EventBridge triggers our AI agent. It writes these alerts, and SNS sends them by email.

## 2:34 Live dashboard: Assistant

Finally, we ask the agent a question. LangChain lets the model choose a tool and fetch the live forecast. A language model on Groq then writes the answer. Its key is kept in Secrets Manager.

## 2:49 Running and monitored

CloudWatch shows our five Lambdas running without errors. The platform costs about one dollar thirty a day. From raw readings to clear advice, the pipeline is live. Thank you.

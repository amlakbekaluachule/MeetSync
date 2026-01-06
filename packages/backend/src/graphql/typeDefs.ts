import { gql } from 'graphql-tag';

export const typeDefs = gql`
  scalar DateTime

  type User {
    id: ID!
    email: String!
    firstName: String!
    lastName: String!
    avatar: String
    timezone: String!
    createdAt: DateTime!
  }

  type Meeting {
    id: ID!
    title: String!
    description: String
    startTime: DateTime!
    endTime: DateTime!
    status: MeetingStatus!
    roomId: String!
    host: User!
    isRecurring: Boolean!
    recurrenceRule: String
    participants: [Participant!]!
    createdAt: DateTime!
    updatedAt: DateTime!
  }

  type Participant {
    id: ID!
    user: User!
    meeting: Meeting!
    joinedAt: DateTime
    leftAt: DateTime
    isHost: Boolean!
    status: ParticipantStatus!
  }

  type CalendarConnection {
    id: ID!
    provider: CalendarProvider!
    calendarId: String
    isActive: Boolean!
    createdAt: DateTime!
  }

  enum MeetingStatus {
    SCHEDULED
    IN_PROGRESS
    COMPLETED
    CANCELLED
  }

  enum ParticipantStatus {
    INVITED
    ACCEPTED
    DECLINED
    JOINED
    LEFT
  }

  enum CalendarProvider {
    GOOGLE
    OUTLOOK
    APPLE
  }

  type Query {
    me: User
    meetings: [Meeting!]!
    meeting(id: ID!): Meeting
    meetingByRoomId(roomId: String!): Meeting
    searchUsers(query: String!): [User!]!
    calendarConnections: [CalendarConnection!]!
  }

  type Mutation {
    createMeeting(
      title: String!
      description: String
      startTime: DateTime!
      endTime: DateTime!
      participantIds: [ID!]
    ): Meeting!
    
    updateMeeting(
      id: ID!
      title: String
      description: String
      startTime: DateTime
      endTime: DateTime
    ): Meeting!
    
    deleteMeeting(id: ID!): Boolean!
    
    joinMeeting(roomId: String!): Participant!
    leaveMeeting(meetingId: ID!): Boolean!
    
    connectCalendar(
      provider: CalendarProvider!
      accessToken: String!
      refreshToken: String
      tokenExpiry: DateTime
      calendarId: String
    ): CalendarConnection!
    
    disconnectCalendar(id: ID!): Boolean!
  }

  type Subscription {
    meetingUpdated(meetingId: ID!): Meeting!
    participantJoined(meetingId: ID!): Participant!
    participantLeft(meetingId: ID!): Participant!
  }
`;

